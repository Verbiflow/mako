//! This process's CPU (as a share of one core since the last sample) and resident memory, for the stats it prints.

use std::time::Instant;

pub struct Usage {
    at: Instant,
    cpu: f64,
}

impl Usage {
    pub fn start() -> Usage {
        Usage { at: Instant::now(), cpu: cpu_seconds() }
    }

    /// Percent of one core since the last sample, and megabytes resident now.
    pub fn sample(&mut self) -> (f64, f64) {
        let (now, cpu) = (Instant::now(), cpu_seconds());
        let wall = now.duration_since(self.at).as_secs_f64().max(1e-6);
        let share = (cpu - self.cpu) / wall * 100.0;
        self.at = now;
        self.cpu = cpu;
        ((share * 10.0).round() / 10.0, (resident_bytes() as f64 / 1_048_576.0 * 10.0).round() / 10.0)
    }
}

#[cfg(unix)]
fn cpu_seconds() -> f64 {
    let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
    unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) };
    let t = |tv: libc::timeval| tv.tv_sec as f64 + tv.tv_usec as f64 / 1e6;
    t(usage.ru_utime) + t(usage.ru_stime)
}

#[cfg(target_os = "linux")]
fn resident_bytes() -> u64 {
    std::fs::read_to_string("/proc/self/statm")
        .ok()
        .and_then(|s| s.split_whitespace().nth(1)?.parse::<u64>().ok())
        .map_or(0, |pages| pages * 4096)
}

#[cfg(target_os = "macos")]
fn resident_bytes() -> u64 {
    // The footprint Activity Monitor shows as Memory: what this process costs the machine.
    #[repr(C)]
    #[derive(Default)]
    struct RusageInfoV2 {
        uuid: [u8; 16],
        user_time: u64,
        system_time: u64,
        pkg_idle_wkups: u64,
        interrupt_wkups: u64,
        pageins: u64,
        wired_size: u64,
        resident_size: u64,
        phys_footprint: u64,
        rest: [u64; 16],
    }
    extern "C" {
        fn proc_pid_rusage(pid: i32, flavor: i32, buffer: *mut RusageInfoV2) -> i32;
    }
    let mut info = RusageInfoV2::default();
    if unsafe { proc_pid_rusage(std::process::id() as i32, 2, &mut info) } == 0 {
        info.phys_footprint
    } else {
        0
    }
}

#[cfg(windows)]
fn cpu_seconds() -> f64 {
    use windows_sys::Win32::Foundation::FILETIME;
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
    let zero = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
    let (mut a, mut b, mut kernel, mut user) = (zero, zero, zero, zero);
    unsafe { GetProcessTimes(GetCurrentProcess(), &mut a, &mut b, &mut kernel, &mut user) };
    let s = |t: FILETIME| ((t.dwHighDateTime as u64) << 32 | t.dwLowDateTime as u64) as f64 / 1e7;
    s(kernel) + s(user)
}

#[cfg(windows)]
fn resident_bytes() -> u64 {
    use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    let mut counters: PROCESS_MEMORY_COUNTERS = unsafe { std::mem::zeroed() };
    counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb) };
    counters.PagefileUsage as u64
}
