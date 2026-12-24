import { stoppingSignal } from "./host-stopping.js"
import { onThisComputer, SEALED_VARIABLE, sealedHost } from "./sealed-host.js"

/*
 * The host's own HTTP requests, apart from `host-stopping.ts` so Electron's main process, which starts the host's
 * commands but sends none of these, doesn't load them.
 */

/** Headers that carry a credential: a bearer token, an API key, a session's cookie, an account to bill. */
const CREDENTIAL_HEADERS: readonly string[] = ["authorization", "proxy-authorization", "x-api-key", "x-goog-api-key", "api-key", "cookie", "chatgpt-account-id"]

/** Where a request goes, however it was given. */
function requestUrl(input: Parameters<typeof fetch>[0]): URL | undefined {
  return input instanceof Request ? URL.parse(input.url) ?? undefined : input instanceof URL ? input : URL.parse(input) ?? undefined
}

/**
 * Why a sealed host doesn't send this request, or nothing: one to another computer that carries a credential, in its
 * headers or, for `account` (a request that signs in with a key in its body), anywhere. A test or development world
 * whose host can see the person's home or variables would otherwise read their usage, or spend, on their account.
 */
function sealedRequestRefusal(input: Parameters<typeof fetch>[0], init: RequestInit | undefined, account: boolean): string | undefined {
  if (!sealedHost()) return undefined
  const url = requestUrl(input)
  if (url && onThisComputer(url)) return undefined
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  const credential = account ? "an account's credential" : CREDENTIAL_HEADERS.find((name) => headers.has(name))
  if (!credential) return undefined
  return `A sealed host (${SEALED_VARIABLE}=1) sends no credential to another computer; this request takes its ${credential} to ${url?.host ?? "an address it can't read"}.`
}

function stoppingFetch(input: Parameters<typeof fetch>[0], init: RequestInit | undefined, account: boolean): Promise<Response> {
  const refusal = sealedRequestRefusal(input, init, account)
  if (refusal) return Promise.reject(new Error(refusal))
  const signal = stoppingSignal(init?.signal ?? (input instanceof Request ? input.signal : undefined))
  return fetch(input, { ...init, ...signal && { signal } })
}

/** `fetch` that stops with the host; a sealed host's sends no credential in its headers to another computer. */
export const hostFetch: typeof fetch = (input, init) => stoppingFetch(input, init, false)

/**
 * `hostFetch` for a request that signs a harness account in where no header shows it (a key in its body): a sealed
 * host sends it to no other computer.
 */
export const accountFetch: typeof fetch = (input, init) => stoppingFetch(input, init, true)
