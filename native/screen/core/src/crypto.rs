//! Each datagram sealed with ChaCha20-Poly1305 under keys only the two ends have.
//!
//! Each end makes a fresh X25519 key pair for one view. The viewer's public key goes to the device inside its signed
//! watch request, which the device checks against its trusted devices before anything is captured; the device's goes
//! back over the same authenticated channel. Both derive one key per direction from the shared secret (HKDF-SHA256
//! over both public keys), so a datagram from anyone else, or one replayed, is dropped unread.
//!
//! A sealed datagram is a 12-byte header, which is also its nonce and its associated data, then the ciphertext and
//! the 16-byte tag. The header is `1`, the direction, two zero bytes and a 64-bit counter that never repeats under a key.

use chacha20poly1305::aead::{AeadInPlace, KeyInit};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce, Tag};
use hkdf::Hkdf;
use sha2::Sha256;
use x25519_dalek::{PublicKey, StaticSecret};

pub const HEADER: usize = 12;
pub const TAG: usize = 16;
const VERSION: u8 = 1;
const SALT: &[u8] = b"mako-screen/1";

/// Which end this is: the device whose screen is shown, or the viewer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Device,
    Viewer,
}

impl Role {
    fn direction(self) -> u8 {
        match self {
            Role::Device => 0,
            Role::Viewer => 1,
        }
    }
}

pub struct KeyPair {
    secret: StaticSecret,
    pub public: [u8; 32],
}

impl KeyPair {
    pub fn generate() -> KeyPair {
        let mut bytes = [0u8; 32];
        getrandom::getrandom(&mut bytes).expect("the system's random source");
        let secret = StaticSecret::from(bytes);
        let public = PublicKey::from(&secret).to_bytes();
        KeyPair { secret, public }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct WeakKey;

/// One end's keys for a view: it seals what it sends and opens what the other end sent. The halves split apart, so
/// the thread that sends and the one that receives each own one.
pub struct Keys {
    pub sealer: Sealer,
    pub opener: Opener,
}

pub struct Sealer {
    key: ChaCha20Poly1305,
    direction: u8,
    counter: u64,
}

pub struct Opener {
    key: ChaCha20Poly1305,
    direction: u8,
    replay: Replay,
}

impl Keys {
    pub fn derive(own: &KeyPair, theirs: &[u8; 32], role: Role) -> Result<Keys, WeakKey> {
        let shared = own.secret.diffie_hellman(&PublicKey::from(*theirs));
        if !shared.was_contributory() {
            return Err(WeakKey);
        }
        let (viewer, device) = match role {
            Role::Viewer => (&own.public, theirs),
            Role::Device => (theirs, &own.public),
        };
        let mut info = [0u8; 64];
        info[..32].copy_from_slice(viewer);
        info[32..].copy_from_slice(device);
        let mut okm = [0u8; 64];
        Hkdf::<Sha256>::new(Some(SALT), shared.as_bytes()).expand(&info, &mut okm).expect("64 bytes is a valid length");
        let to_viewer = ChaCha20Poly1305::new(Key::from_slice(&okm[..32]));
        let to_device = ChaCha20Poly1305::new(Key::from_slice(&okm[32..]));
        let (send, receive) = match role {
            Role::Device => (to_viewer, to_device),
            Role::Viewer => (to_device, to_viewer),
        };
        let direction = role.direction();
        Ok(Keys { sealer: Sealer { key: send, direction, counter: 0 }, opener: Opener { key: receive, direction, replay: Replay::default() } })
    }

    pub fn seal(&mut self, plaintext: &[u8], out: &mut Vec<u8>) {
        self.sealer.seal(plaintext, out)
    }

    pub fn open<'a>(&mut self, datagram: &'a mut [u8]) -> Option<&'a [u8]> {
        self.opener.open(datagram)
    }
}

impl Sealer {

    /// `plaintext` sealed into `out`, replacing what it held.
    pub fn seal(&mut self, plaintext: &[u8], out: &mut Vec<u8>) {
        self.counter += 1;
        out.clear();
        out.extend_from_slice(&[VERSION, self.direction, 0, 0]);
        out.extend_from_slice(&self.counter.to_be_bytes());
        out.extend_from_slice(plaintext);
        let (header, body) = out.split_at_mut(HEADER);
        let tag = self.key.encrypt_in_place_detached(Nonce::from_slice(header), header, body).expect("a datagram is far below the limit");
        out.extend_from_slice(&tag);
    }
}

impl Opener {

    /// The plaintext of a datagram the other end sealed, in place: none if it isn't theirs, was changed, or came before.
    pub fn open<'a>(&mut self, datagram: &'a mut [u8]) -> Option<&'a [u8]> {
        if datagram.len() < HEADER + TAG || datagram[0] != VERSION || datagram[1] != 1 - self.direction {
            return None;
        }
        let counter = u64::from_be_bytes(datagram[4..12].try_into().unwrap());
        if !self.replay.fresh(counter) {
            return None;
        }
        let (header, rest) = datagram.split_at_mut(HEADER);
        let (body, tag) = rest.split_at_mut(rest.len() - TAG);
        self.key.decrypt_in_place_detached(Nonce::from_slice(header), header, body, Tag::from_slice(tag)).ok()?;
        self.replay.mark(counter);
        Some(body)
    }
}

/// The counters seen recently: one at most 1024 behind the newest is taken once; anything older is dropped.
#[derive(Default)]
struct Replay {
    newest: u64,
    seen: [u64; 16],
}

impl Replay {
    const SPAN: u64 = 1024;

    fn fresh(&self, counter: u64) -> bool {
        if counter == 0 {
            return false;
        }
        if counter > self.newest {
            return true;
        }
        let behind = self.newest - counter;
        behind < Self::SPAN && self.seen[(counter % Self::SPAN / 64) as usize] & (1 << (counter % 64)) == 0
    }

    fn mark(&mut self, counter: u64) {
        if counter > self.newest {
            // Forget the slots the window moved past.
            let moved = (counter - self.newest).min(Self::SPAN);
            for step in 1..=moved {
                let slot = self.newest + step;
                self.seen[(slot % Self::SPAN / 64) as usize] &= !(1 << (slot % 64));
            }
            self.newest = counter;
        }
        self.seen[(counter % Self::SPAN / 64) as usize] |= 1 << (counter % 64);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair() -> (Keys, Keys) {
        let device = KeyPair::generate();
        let viewer = KeyPair::generate();
        (Keys::derive(&device, &viewer.public, Role::Device).unwrap(), Keys::derive(&viewer, &device.public, Role::Viewer).unwrap())
    }

    #[test]
    fn each_end_opens_what_the_other_sealed() {
        let (mut device, mut viewer) = pair();
        let mut sealed = Vec::new();
        device.seal(b"picture", &mut sealed);
        assert_eq!(viewer.open(&mut sealed.clone()).unwrap(), b"picture");
        viewer.seal(b"click", &mut sealed);
        assert_eq!(device.open(&mut sealed.clone()).unwrap(), b"click");
    }

    #[test]
    fn its_own_changed_replayed_or_foreign_datagrams_are_dropped() {
        let (mut device, mut viewer) = pair();
        let mut sealed = Vec::new();
        device.seal(b"picture", &mut sealed);
        assert!(device.open(&mut sealed.clone()).is_none(), "its own direction");
        let mut changed = sealed.clone();
        changed[HEADER] ^= 1;
        assert!(viewer.open(&mut changed).is_none(), "changed");
        assert!(viewer.open(&mut sealed.clone()).is_some());
        assert!(viewer.open(&mut sealed.clone()).is_none(), "replayed");
        let (mut stranger, _) = pair();
        stranger.seal(b"picture", &mut sealed);
        assert!(viewer.open(&mut sealed).is_none(), "another view's keys");
    }

    #[test]
    fn late_datagrams_are_taken_once_within_the_window() {
        let mut replay = Replay::default();
        for counter in [5, 3, 4, 1, 2] {
            assert!(replay.fresh(counter));
            replay.mark(counter);
        }
        assert!(!replay.fresh(3));
        replay.mark(2000);
        assert!(!replay.fresh(900), "too far behind");
        assert!(replay.fresh(1999));
        replay.mark(1999);
        assert!(!replay.fresh(1999));
    }

    #[test]
    fn a_weak_public_key_is_refused() {
        assert!(Keys::derive(&KeyPair::generate(), &[0; 32], Role::Device).is_err());
    }
}
