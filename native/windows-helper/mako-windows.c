// mako-windows: what Mako's host on Windows needs of Win32 that Node doesn't expose, as one small static .exe run by its
// whole path (packages/host/src/base/windows-helper.ts). A usage error exits 2.
//
//   mako-windows watch-network           prints "ready", then "changed" for default routes and addresses until stdin closes.
//
//   mako-windows sid                     this process's user, as a SID string (S-1-5-21-...)
//   mako-windows secure-pipe <pipe>...   narrows each listening pipe's DACL to D:P(D;;FA;;;NU)(A;;FA;;;SY)(A;;FA;;;<user>):
//                                        network logons denied, only SYSTEM and this user allowed. Its owner opens it
//                                        with WRITE_DAC (SQOS identification: the server may not act as us) and sets
//                                        it there; a pipe's security is its name's, so later instances keep it.
//                                        Prints "secured" or "failed <step> <error>".
//   mako-windows trusted <path>... | -   whether the program at each path (or each line of stdin, UTF-8) is this
//                                        user's choice: where it really is, the file, the DLLs beside it, its folder
//                                        (files it hands down included) and every folder above, owned by this user,
//                                        SYSTEM, Administrators or TrustedInstaller and writable by no one else; as it
//                                        was named, every folder and link on the way beyond anyone else's repointing,
//                                        deleting or renaming. Prints "trusted <real path> <volume serial>:<file index>"
//                                        or "untrusted <why>".
//   mako-windows publish-at             verify both identities and rename relative to the pinned parent, after host approval.
//   mako-windows tree-use <folder>     "clear" or "held", then "done". Incomplete inspections exit 1.
//   mako-windows holders <path>         the processes with the file at <path> open, as Windows' Restart Manager knows
//                                        them: "holder <pid>" a line, then "done". Short of a whole answer it prints
//                                        "failed <step> <error>" and exits 1, so no part of a list reads as all of it.
//   mako-windows run-in-job <pid> <command line>
//                                        runs the command in a job that ends its whole tree when this helper ends:
//                                        with the command, or when process <pid> (its owner) is gone. The tree runs a
//                                        priority class below Mako's own.
//   mako-windows machine                 answers each line of stdin until it closes, so one process reads the machine
//                                        for as long as the host runs. "memory": "memory <available> <physical>
//                                        <commit available> <commit limit>", in bytes. "processes": a line each,
//                                        "process <pid> <parent> <working set> <private> <cpu 100ns> <started>
//                                        <command line>", then "done".
//
// Built with MSVC, /MT (scripts/build-windows-helper.mjs).
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <windows.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#include <aclapi.h>
// The SDK's own header has a nameless union (C4201), which /W4 /WX would fail on.
#pragma warning(push)
#pragma warning(disable : 4201)
#include <restartmanager.h>
#pragma warning(pop)
#include <sddl.h>
#include <fcntl.h>
#include <io.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "iphlpapi.lib")
#pragma comment(lib, "rstrtmgr.lib")

static PSID user_sid(void) {
  static BYTE buffer[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
  HANDLE token;
  DWORD size = 0;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return NULL;
  BOOL ok = GetTokenInformation(token, TokenUser, buffer, sizeof(buffer), &size);
  CloseHandle(token);
  return ok ? ((TOKEN_USER *)buffer)->User.Sid : NULL;
}

static int print_sid(void) {
  PSID sid = user_sid();
  LPWSTR text = NULL;
  if (!sid || !ConvertSidToStringSidW(sid, &text)) {
    wprintf(L"failed sid %lu\n", GetLastError());
    return 1;
  }
  wprintf(L"%ls\n", text);
  LocalFree(text);
  return 0;
}

static void secure_pipe(const wchar_t *pipe) {
  LPWSTR sid_text = NULL;
  PSID sid = user_sid();
  if (!sid || !ConvertSidToStringSidW(sid, &sid_text)) {
    wprintf(L"failed sid %lu\n", GetLastError());
    return;
  }
  wchar_t sddl[256];
  swprintf(sddl, 256, L"D:P(D;;FA;;;NU)(A;;FA;;;SY)(A;;FA;;;%ls)", sid_text);
  LocalFree(sid_text);
  HANDLE handle = INVALID_HANDLE_VALUE;
  for (int attempt = 0; attempt < 200; attempt++) {
    handle = CreateFileW(pipe, READ_CONTROL | WRITE_DAC, 0, NULL, OPEN_EXISTING, SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, NULL);
    if (handle != INVALID_HANDLE_VALUE || GetLastError() != ERROR_PIPE_BUSY) break;
    WaitNamedPipeW(pipe, 25);
  }
  if (handle == INVALID_HANDLE_VALUE) {
    wprintf(L"failed open %lu\n", GetLastError());
    return;
  }
  PSECURITY_DESCRIPTOR descriptor = NULL;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, &descriptor, NULL)) {
    wprintf(L"failed sddl %lu\n", GetLastError());
    CloseHandle(handle);
    return;
  }
  BOOL present = FALSE, defaulted = FALSE;
  PACL dacl = NULL;
  GetSecurityDescriptorDacl(descriptor, &present, &dacl, &defaulted);
  DWORD set = SetSecurityInfo(handle, SE_KERNEL_OBJECT, DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, NULL, NULL, dacl, NULL);
  LocalFree(descriptor);
  CloseHandle(handle);
  if (set == ERROR_SUCCESS) wprintf(L"secured\n");
  else wprintf(L"failed set %lu\n", set);
}

static BOOL sid_is(PSID sid, const wchar_t *text) {
  PSID other = NULL;
  if (!ConvertStringSidToSidW(text, &other)) return FALSE;
  BOOL same = EqualSid(sid, other);
  LocalFree(other);
  return same;
}

/** SYSTEM, Administrators, TrustedInstaller, or this user. `sid` is valid. */
static BOOL trusted_sid(PSID sid) {
  PSID user = user_sid();
  return (user && EqualSid(sid, user)) || sid_is(sid, L"S-1-5-18") || sid_is(sid, L"S-1-5-32-544") ||
         sid_is(sid, L"S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464");
}

/** What an ACE says, read with every bound checked: not an allow, an allow to `sid` of `mask`, or malformed. */
typedef enum { ACE_OTHER, ACE_ALLOW, ACE_MALFORMED } AceKind;

/**
 * Reads an allow ACE of every kind (plain, callback, object, callback object): its mask and the SID it grants, which
 * must lie whole within the ACE and be valid. An object ACE's SID follows the GUIDs its flags say are present.
 */
static AceKind read_ace(ACE_HEADER *header, ACCESS_MASK *mask, PSID *sid) {
  BYTE *start = (BYTE *)header;
  BYTE *at;
  switch (header->AceType) {
    case ACCESS_ALLOWED_ACE_TYPE:
    case ACCESS_ALLOWED_CALLBACK_ACE_TYPE: {
      if (header->AceSize < sizeof(ACE_HEADER) + sizeof(ACCESS_MASK)) return ACE_MALFORMED;
      ACCESS_ALLOWED_ACE *ace = (ACCESS_ALLOWED_ACE *)header;
      *mask = ace->Mask;
      at = (BYTE *)&ace->SidStart;
      break;
    }
    case ACCESS_ALLOWED_OBJECT_ACE_TYPE:
    case ACCESS_ALLOWED_CALLBACK_OBJECT_ACE_TYPE: {
      if (header->AceSize < sizeof(ACE_HEADER) + sizeof(ACCESS_MASK) + sizeof(DWORD)) return ACE_MALFORMED;
      ACCESS_ALLOWED_OBJECT_ACE *ace = (ACCESS_ALLOWED_OBJECT_ACE *)header;
      at = (BYTE *)&ace->ObjectType;
      if (ace->Flags & ACE_OBJECT_TYPE_PRESENT) at += sizeof(GUID);
      if (ace->Flags & ACE_INHERITED_OBJECT_TYPE_PRESENT) at += sizeof(GUID);
      *mask = ace->Mask;
      break;
    }
    default:
      return ACE_OTHER;
  }
  size_t offset = (size_t)(at - start);
  // A SID's fixed part is 8 bytes, its sub-authority count the second; all of it must lie within the ACE.
  if (offset + 8 > header->AceSize) return ACE_MALFORMED;
  if (offset + GetSidLengthRequired(at[1]) > header->AceSize || !IsValidSid((PSID)at)) return ACE_MALFORMED;
  *sid = (PSID)at;
  return ACE_ALLOW;
}

/** Write to a file: its data, its permissions or owner, or deleting it. */
#define FILE_WRITES (FILE_WRITE_DATA | FILE_APPEND_DATA | DELETE | WRITE_DAC | WRITE_OWNER | GENERIC_WRITE | GENERIC_ALL)
/** The folder holding the program: nobody else may add to it, replace or delete in it, or take it. */
#define FOLDER_WRITES (FILE_ADD_FILE | FILE_ADD_SUBDIRECTORY | FILE_DELETE_CHILD | DELETE | WRITE_DAC | WRITE_OWNER | GENERIC_WRITE | GENERIC_ALL)
/**
 * A folder above it: nobody else may delete or rename what's in it, or take it. Making a new folder there, as every
 * user may at `C:\`, changes nothing already on the path.
 */
#define ABOVE_WRITES (FILE_DELETE_CHILD | DELETE | WRITE_DAC | WRITE_OWNER | GENERIC_ALL)
/** A link or junction itself: nobody else may repoint it (its data or attributes), delete it or take it. */
#define LINK_WRITES (FILE_WRITE_DATA | FILE_WRITE_ATTRIBUTES | FILE_WRITE_EA | DELETE | WRITE_DAC | WRITE_OWNER | GENERIC_WRITE | GENERIC_ALL)

#define WHY 8192

/**
 * Whether `path`'s owner and DACL leave `mask` to trusted SIDs; `why` says why not. `link` reads the link or junction
 * at `path` itself rather than what it leads to. With `files_inside`, an inherit-only ACE counts too when files
 * inherit it and it lets them be written: a file made there later would be writable by another. A DACL that can't be
 * read, or an ACE that can't be, is never trusted.
 */
static BOOL check(const wchar_t *path, ACCESS_MASK mask, BOOL files_inside, BOOL link, wchar_t *why) {
  HANDLE handle = CreateFileW(path, READ_CONTROL, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING,
                              FILE_FLAG_BACKUP_SEMANTICS | (link ? FILE_FLAG_OPEN_REPARSE_POINT : 0), NULL);
  if (handle == INVALID_HANDLE_VALUE) {
    swprintf(why, WHY, L"unopenable %lu %ls", GetLastError(), path);
    return FALSE;
  }
  PSID owner = NULL;
  PACL dacl = NULL;
  PSECURITY_DESCRIPTOR descriptor = NULL;
  DWORD read = GetSecurityInfo(handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, &owner, NULL, &dacl, NULL, &descriptor);
  CloseHandle(handle);
  if (read != ERROR_SUCCESS) {
    swprintf(why, WHY, L"unreadable %lu %ls", read, path);
    return FALSE;
  }
  BOOL holds = FALSE;
  if (!owner || !IsValidSid(owner) || !trusted_sid(owner)) swprintf(why, WHY, L"owned by another %ls", path);
  else if (!dacl) swprintf(why, WHY, L"no DACL %ls", path);
  else {
    holds = TRUE;
    for (DWORD index = 0; index < dacl->AceCount && holds; index++) {
      ACE_HEADER *header = NULL;
      ACCESS_MASK granted = 0;
      PSID sid = NULL;
      if (!GetAce(dacl, index, (LPVOID *)&header)) {
        swprintf(why, WHY, L"an unreadable ACE %ls", path);
        holds = FALSE;
        break;
      }
      AceKind kind = read_ace(header, &granted, &sid);
      if (kind == ACE_OTHER) continue;
      if (kind == ACE_MALFORMED) {
        swprintf(why, WHY, L"a malformed ACE %ls", path);
        holds = FALSE;
        break;
      }
      ACCESS_MASK applies = mask;
      if (header->AceFlags & INHERIT_ONLY_ACE) {
        // CREATOR OWNER's inherit-only grant goes to whoever makes the file, whose ownership is checked itself.
        if (!files_inside || !(header->AceFlags & OBJECT_INHERIT_ACE) || sid_is(sid, L"S-1-3-0")) continue;
        applies = FILE_WRITES;
      }
      if ((granted & applies) && !trusted_sid(sid)) {
        LPWSTR text = NULL;
        ConvertSidToStringSidW(sid, &text);
        swprintf(why, WHY, L"writable by %ls %ls", text ? text : L"?", path);
        if (text) LocalFree(text);
        holds = FALSE;
      }
    }
  }
  LocalFree(descriptor);
  return holds;
}

/** Cuts `folder` to the one above it in place: `C:\a\b` to `C:\a`, `C:\a` to `C:\`; FALSE at the root. */
static BOOL up(wchar_t *folder) {
  size_t length = wcslen(folder);
  wchar_t *cut = wcsrchr(folder, L'\\');
  if (!cut || length <= 3) return FALSE;
  if (cut == folder + 2) folder[3] = 0;
  else *cut = 0;
  return TRUE;
}

/**
 * Where `path` really is, through every link and junction (`GetFinalPathNameByHandleW`), as a drive path, with the
 * file's identity (its volume's serial and its index there); FALSE for one that can't be opened, or is on a share.
 */
static BOOL final_path(const wchar_t *path, wchar_t *out, DWORD size, wchar_t *identity, wchar_t *why) {
  HANDLE handle = CreateFileW(path, 0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, NULL);
  if (handle == INVALID_HANDLE_VALUE) {
    swprintf(why, WHY, L"unopenable %lu %ls", GetLastError(), path);
    return FALSE;
  }
  wchar_t raw[MAX_PATH * 4];
  BY_HANDLE_FILE_INFORMATION info;
  DWORD length = GetFinalPathNameByHandleW(handle, raw, MAX_PATH * 4, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
  BOOL known = GetFileInformationByHandle(handle, &info);
  CloseHandle(handle);
  if (!length || length >= MAX_PATH * 4 || !known) {
    swprintf(why, WHY, L"unresolvable %lu %ls", GetLastError(), path);
    return FALSE;
  }
  if (wcsncmp(raw, L"\\\\?\\UNC\\", 8) == 0) {
    swprintf(why, WHY, L"on a network share %ls", path);
    return FALSE;
  }
  const wchar_t *drive = wcsncmp(raw, L"\\\\?\\", 4) == 0 ? raw + 4 : raw;
  swprintf(out, size, L"%ls", drive);
  swprintf(identity, 64, L"%08lx:%08lx%08lx", info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow);
  return TRUE;
}

/** Each DLL beside the program, which Windows loads from its folder first: none may be another's to write. */
static BOOL dlls_hold(const wchar_t *folder, wchar_t *why) {
  wchar_t pattern[MAX_PATH * 4 + 8], file[MAX_PATH * 4 + 260];
  swprintf(pattern, MAX_PATH * 4 + 8, L"%ls\\*.dll", folder);
  WIN32_FIND_DATAW found;
  HANDLE search = FindFirstFileW(pattern, &found);
  if (search == INVALID_HANDLE_VALUE) return TRUE;
  BOOL holds = TRUE;
  do {
    if (found.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) continue;
    swprintf(file, MAX_PATH * 4 + 260, L"%ls\\%ls", folder, found.cFileName);
    holds = check(file, FILE_WRITES, FALSE, FALSE, why);
  } while (holds && FindNextFileW(search, &found));
  FindClose(search);
  return holds;
}

/**
 * Whether the program at `path` is this user's choice. Where it really is (through links and junctions): the file,
 * the DLLs beside it, the folder holding it (files it hands down included) and every folder above, owned by this user,
 * SYSTEM, Administrators or TrustedInstaller and writable by no one else. And as it was named: every folder on that
 * path, links and junctions read as themselves, beyond anyone else's repointing, deleting or renaming. Prints
 * `trusted <where it really is> <volume serial>:<file index>`, which is what is started and kept, or `untrusted <why>`.
 */
static void trusted(const wchar_t *path) {
  static wchar_t written[MAX_PATH * 4], real[MAX_PATH * 4], folder[MAX_PATH * 4], why[WHY];
  wchar_t identity[64];
  if (!GetFullPathNameW(path, MAX_PATH * 4, written, NULL)) {
    wprintf(L"untrusted unnamed %lu\n", GetLastError());
    return;
  }
  // As named: each folder from the program's own up, a link or junction read as itself.
  swprintf(folder, MAX_PATH * 4, L"%ls", written);
  while (up(folder)) {
    DWORD attributes = GetFileAttributesW(folder);
    BOOL link = attributes != INVALID_FILE_ATTRIBUTES && (attributes & FILE_ATTRIBUTE_REPARSE_POINT);
    if (!check(folder, link ? LINK_WRITES : ABOVE_WRITES, FALSE, link, why)) {
      wprintf(L"untrusted %ls\n", why);
      return;
    }
  }
  DWORD named = GetFileAttributesW(written);
  if (named != INVALID_FILE_ATTRIBUTES && (named & FILE_ATTRIBUTE_REPARSE_POINT) && !check(written, LINK_WRITES, FALSE, TRUE, why)) {
    wprintf(L"untrusted %ls\n", why);
    return;
  }
  // Where it really is.
  if (!final_path(written, real, MAX_PATH * 4, identity, why)) {
    wprintf(L"untrusted %ls\n", why);
    return;
  }
  DWORD attributes = GetFileAttributesW(real);
  if (attributes == INVALID_FILE_ATTRIBUTES || (attributes & FILE_ATTRIBUTE_DIRECTORY)) {
    wprintf(L"untrusted not a program %ls\n", real);
    return;
  }
  if (!check(real, FILE_WRITES, FALSE, FALSE, why)) {
    wprintf(L"untrusted %ls\n", why);
    return;
  }
  swprintf(folder, MAX_PATH * 4, L"%ls", real);
  if (!up(folder) || !check(folder, FOLDER_WRITES, TRUE, FALSE, why) || !dlls_hold(folder, why)) {
    wprintf(L"untrusted %ls\n", why[0] ? why : L"no folder");
    return;
  }
  while (up(folder))
    if (!check(folder, ABOVE_WRITES, FALSE, FALSE, why)) {
      wprintf(L"untrusted %ls\n", why);
      return;
    }
  wprintf(L"trusted %ls %ls\n", real, identity);
}

/** Paths to ask about, one a line on stdin (UTF-8), so no command line's length bounds a batch. */
static void trusted_from_stdin(void) {
  static char line[MAX_PATH * 12];
  static wchar_t path[MAX_PATH * 4];
  while (fgets(line, sizeof(line), stdin)) {
    size_t length = strlen(line);
    while (length && (line[length - 1] == '\n' || line[length - 1] == '\r')) line[--length] = 0;
    if (!length) continue;
    if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, line, -1, path, MAX_PATH * 4)) {
      wprintf(L"untrusted unreadable path\n");
      continue;
    }
    trusted(path);
    fflush(stdout);
  }
}

/**
 * `run-in-job <owner pid> <command line>`: runs the command in a job object of this helper's that ends every process
 * in it when its last handle closes, which is when this helper ends, however it ends. The command line is the rest of
 * this process's own, passed on as written, and the command gets this helper's standard handles and every other
 * handle its starter passed down (`STARTUPINFO`, as received). The helper ends, and the job with it, when the command
 * ends (with its exit code) or when the owner does: a host that is killed outright leaves none of its children's
 * trees behind, and ending this helper ends the whole tree with no parent pids to follow. A command that makes jobs
 * of its own nests them inside (Windows 8 and later).
 *
 * What an agent runs has a priority class, and a memory priority, a step below Mako's: the host and desk stay usable
 * while an agent's builds fill every core, and Windows takes a build's pages back before theirs. Both are set before
 * the command runs, so everything it starts inherits them, and whatever class Mako itself was started with.
 *
 * The job is named for this helper's pid, so `machine` can say which processes are in it (`job_children`).
 */
static void job_name(DWORD helper, wchar_t *name, size_t size) {
  swprintf(name, size, L"Local\\mako-job-%lu", helper);
}

static int run_in_job(void) {
  const wchar_t *line = GetCommandLineW();
  const wchar_t *at = wcsstr(line, L" run-in-job ");
  if (!at) return 2;
  at += wcslen(L" run-in-job ");
  while (*at == L' ') at++;
  DWORD owner = 0;
  while (*at >= L'0' && *at <= L'9') owner = owner * 10 + (DWORD)(*at++ - L'0');
  while (*at == L' ') at++;
  if (!owner || !*at) return 2;
  size_t length = wcslen(at) + 1;
  wchar_t *command = (wchar_t *)HeapAlloc(GetProcessHeap(), 0, length * sizeof(wchar_t));
  if (!command) return 1;
  memcpy(command, at, length * sizeof(wchar_t));

  HANDLE host = OpenProcess(SYNCHRONIZE, FALSE, owner);
  wchar_t name[64];
  job_name(GetCurrentProcessId(), name, 64);
  HANDLE job = CreateJobObjectW(NULL, name);
  if (job) {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits;
    ZeroMemory(&limits, sizeof(limits));
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // Where this process can't join a job (one it is already in forbids nesting), the command runs without one.
    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)) || !AssignProcessToJobObject(job, GetCurrentProcess())) {
      CloseHandle(job);
      job = NULL;
    }
  }
  STARTUPINFOW startup;
  GetStartupInfoW(&startup);
  PROCESS_INFORMATION started;
  if (!CreateProcessW(NULL, command, NULL, NULL, TRUE, CREATE_SUSPENDED | BELOW_NORMAL_PRIORITY_CLASS, NULL, NULL, &startup, &started)) {
    fwprintf(stderr, L"mako-windows: the command couldn't start (%lu)\n", GetLastError());
    return 127;
  }
  MEMORY_PRIORITY_INFORMATION pages = { MEMORY_PRIORITY_BELOW_NORMAL };
  SetProcessInformation(started.hProcess, ProcessMemoryPriority, &pages, sizeof(pages));
  ResumeThread(started.hThread);
  CloseHandle(started.hThread);
  HANDLE waited[2] = { started.hProcess, host };
  DWORD which = WaitForMultipleObjects(host ? 2 : 1, waited, FALSE, INFINITE);
  DWORD code = 1;
  // The owner ended first: leaving closes the job, which ends the command and everything it started.
  if (which == WAIT_OBJECT_0) GetExitCodeProcess(started.hProcess, &code);
  return (int)code;
}

/**
 * Who has a file open: Windows has no lsof, and the Restart Manager is how it tells an installer which programs hold a
 * file. Before reopening a harness's session the host asks this of the session's own file, as lsof is asked on a Mac.
 * The list can grow between asking its length and reading it, so it's read again, a few times at most.
 */
static int holders(const wchar_t *path) {
  DWORD session;
  WCHAR key[CCH_RM_SESSION_KEY + 1];
  ZeroMemory(key, sizeof(key));
  DWORD error = RmStartSession(&session, 0, key);
  if (error != ERROR_SUCCESS) {
    wprintf(L"failed start %lu\n", error);
    return 1;
  }
  LPCWSTR files[1] = { path };
  error = RmRegisterResources(session, 1, files, 0, NULL, 0, NULL);
  RM_PROCESS_INFO *list = NULL;
  UINT count = 0, needed = 0;
  DWORD reasons = 0;
  for (int attempt = 0; error == ERROR_SUCCESS; attempt++) {
    error = RmGetList(session, &needed, &count, list, &reasons);
    // Read whole, or failed, or still growing on the last try: each is the answer.
    if (error != ERROR_MORE_DATA || attempt == 3) break;
    if (list) HeapFree(GetProcessHeap(), 0, list);
    count = needed + 4;
    list = (RM_PROCESS_INFO *)HeapAlloc(GetProcessHeap(), 0, count * sizeof(RM_PROCESS_INFO));
    error = list ? ERROR_SUCCESS : ERROR_NOT_ENOUGH_MEMORY;
  }
  RmEndSession(session);
  if (error != ERROR_SUCCESS) {
    if (list) HeapFree(GetProcessHeap(), 0, list);
    wprintf(L"failed list %lu\n", error);
    return 1;
  }
  for (UINT at = 0; at < count; at++) wprintf(L"holder %lu\n", list[at].Process.dwProcessId);
  if (list) HeapFree(GetProcessHeap(), 0, list);
  wprintf(L"done\n");
  return 0;
}

// A route can change without an address changing. Ignore lifetime updates to addresses already assigned.
static VOID CALLBACK route_changed(PVOID context, PMIB_IPFORWARD_ROW2 row, MIB_NOTIFICATION_TYPE type) {
  (void)context;
  (void)type;
  if (row && row->DestinationPrefix.PrefixLength == 0) {
    puts("changed");
    fflush(stdout);
  }
}

static VOID CALLBACK address_changed(PVOID context, PMIB_UNICASTIPADDRESS_ROW row, MIB_NOTIFICATION_TYPE type) {
  (void)context;
  (void)row;
  if (type == MibAddInstance || type == MibDeleteInstance) {
    puts("changed");
    fflush(stdout);
  }
}

static int watch_network(void) {
  HANDLE routes = NULL, addresses = NULL;
  if (NotifyRouteChange2(AF_UNSPEC, route_changed, NULL, FALSE, &routes) != NO_ERROR) return 1;
  if (NotifyUnicastIpAddressChange(AF_UNSPEC, address_changed, NULL, FALSE, &addresses) != NO_ERROR) {
    CancelMibChangeNotify2(routes);
    return 1;
  }
  puts("ready");
  fflush(stdout);
  while (getchar() != EOF) {}
  CancelMibChangeNotify2(addresses);
  CancelMibChangeNotify2(routes);
  return 0;
}

/** What `NtQuerySystemInformation(SystemProcessInformation)` says of each process, up to the last field read here. */
typedef struct {
  ULONG next;
  ULONG threads;
  LARGE_INTEGER private_working_set;
  ULONG hard_faults;
  ULONG threads_most;
  ULONGLONG cycles;
  LARGE_INTEGER created;
  LARGE_INTEGER user;
  LARGE_INTEGER kernel;
  struct { USHORT length; USHORT size; wchar_t *text; } image;
  LONG base_priority;
  HANDLE pid;
  HANDLE parent;
  ULONG handles;
  ULONG session;
  ULONG_PTR key;
  SIZE_T virtual_most;
  SIZE_T virtual_size;
  ULONG faults;
  SIZE_T working_set_most;
  SIZE_T working_set;
  SIZE_T paged_pool_most;
  SIZE_T paged_pool;
  SIZE_T nonpaged_pool_most;
  SIZE_T nonpaged_pool;
  SIZE_T private_bytes;
} ProcessEntry;

typedef LONG(NTAPI *QuerySystem)(ULONG, PVOID, ULONG, PULONG);
typedef LONG(NTAPI *QueryProcess)(HANDLE, ULONG, PVOID, ULONG, PULONG);

#define SYSTEM_PROCESS_INFORMATION_CLASS 5
#define PROCESS_COMMAND_LINE_CLASS 60
#define LENGTH_MISMATCH ((LONG)0xC0000004L)

/** One process as `machine` says it: `parent` is 0 where the parent is gone, whose pid may be another process's now. */
typedef struct {
  DWORD pid;
  DWORD parent;
  ProcessEntry *entry;
} Row;

static int by_pid(const void *a, const void *b) {
  DWORD left = ((const Row *)a)->pid, right = ((const Row *)b)->pid;
  return left < right ? -1 : left > right;
}

static Row *row_of(Row *rows, size_t count, DWORD pid) {
  Row wanted = { pid, 0, NULL };
  return (Row *)bsearch(&wanted, rows, count, sizeof(Row), by_pid);
}

/**
 * A provider's shells end while what they started runs on (`render &`), and Windows then names a parent that is gone.
 * The provider's job still holds it, so a process of a `run-in-job` helper's job with no parent there reads as the
 * helper's own child: a tree followed from the helper is everything the agent runs.
 */
static void job_children(Row *rows, size_t count, DWORD helper) {
  wchar_t name[64];
  job_name(helper, name, 64);
  HANDLE job = OpenJobObjectW(JOB_OBJECT_QUERY, FALSE, name);
  if (!job) return;
  DWORD room = 1024;
  JOBOBJECT_BASIC_PROCESS_ID_LIST *members = NULL;
  for (int attempt = 0; attempt < 4; attempt++) {
    DWORD size = (DWORD)(sizeof(*members) + room * sizeof(ULONG_PTR));
    members = (JOBOBJECT_BASIC_PROCESS_ID_LIST *)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, size);
    if (!members || QueryInformationJobObject(job, JobObjectBasicProcessIdList, members, size, NULL)) break;
    HeapFree(GetProcessHeap(), 0, members);
    members = NULL;
    room *= 4;
  }
  CloseHandle(job);
  if (!members) return;
  for (DWORD at = 0; at < members->NumberOfProcessIdsInList; at++) {
    Row *row = row_of(rows, count, (DWORD)members->ProcessIdList[at]);
    if (row && row->pid != helper && !row->parent) row->parent = helper;
  }
  HeapFree(GetProcessHeap(), 0, members);
}

/**
 * A process's program by its whole path, a tab, and its command line on one line. Where Windows won't say one to this
 * user, its image's name stands in, which names no folder.
 */
static void print_command(QueryProcess query, const Row *row) {
  static BYTE buffer[64 * 1024 + 16];
  static wchar_t path[32768];
  HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, row->pid);
  ULONG size = 0;
  DWORD named = 32768;
  if (process && QueryFullProcessImageNameW(process, 0, path, &named)) wprintf(L"%.*ls\t", (int)named, path);
  else wprintf(L"%.*ls\t", (int)(row->entry->image.length / sizeof(wchar_t)), row->entry->image.text ? row->entry->image.text : L"");
  if (process) {
    LONG status = query ? query(process, PROCESS_COMMAND_LINE_CLASS, buffer, sizeof(buffer) - sizeof(wchar_t), &size) : -1;
    CloseHandle(process);
    if (status >= 0) {
      struct { USHORT length; USHORT size; wchar_t *text; } *line = (void *)buffer;
      size_t length = line->length / sizeof(wchar_t);
      for (size_t at = 0; at < length; at++) if (line->text[at] < L' ') line->text[at] = L' ';
      if (length) {
        wprintf(L"%.*ls\n", (int)length, line->text);
        return;
      }
    }
  }
  wprintf(L"%.*ls\n", (int)(row->entry->image.length / sizeof(wchar_t)), row->entry->image.text ? row->entry->image.text : L"");
}

static void print_processes(QuerySystem system, QueryProcess query) {
  // Kept between readings: a machine's list is about the size it was.
  static ULONG size = 512 * 1024;
  BYTE *list = NULL;
  LONG status = LENGTH_MISMATCH;
  for (int attempt = 0; system && attempt < 6 && status == LENGTH_MISMATCH; attempt++) {
    ULONG needed = 0;
    list = (BYTE *)HeapAlloc(GetProcessHeap(), 0, size);
    if (!list) break;
    status = system(SYSTEM_PROCESS_INFORMATION_CLASS, list, size, &needed);
    if (status != LENGTH_MISMATCH) break;
    HeapFree(GetProcessHeap(), 0, list);
    list = NULL;
    size = needed + 64 * 1024;
  }
  if (!list || status < 0) {
    if (list) HeapFree(GetProcessHeap(), 0, list);
    wprintf(L"failed list %ld\n", status);
    return;
  }
  size_t count = 0;
  for (ProcessEntry *entry = (ProcessEntry *)list;; entry = (ProcessEntry *)((BYTE *)entry + entry->next)) {
    count++;
    if (!entry->next) break;
  }
  Row *rows = (Row *)HeapAlloc(GetProcessHeap(), 0, count * sizeof(Row));
  if (!rows) {
    HeapFree(GetProcessHeap(), 0, list);
    wprintf(L"failed list 0\n");
    return;
  }
  size_t at = 0;
  for (ProcessEntry *entry = (ProcessEntry *)list; at < count; entry = (ProcessEntry *)((BYTE *)entry + entry->next)) {
    Row row = { (DWORD)(ULONG_PTR)entry->pid, (DWORD)(ULONG_PTR)entry->parent, entry };
    rows[at++] = row;
  }
  qsort(rows, count, sizeof(Row), by_pid);
  for (at = 0; at < count; at++) {
    Row *parent = row_of(rows, count, rows[at].parent);
    // A parent younger than its child is another process with the pid of the one that's gone.
    if (!parent || parent->entry->created.QuadPart > rows[at].entry->created.QuadPart) rows[at].parent = 0;
  }
  for (at = 0; at < count; at++) {
    ProcessEntry *entry = rows[at].entry;
    if (entry->image.text && entry->image.length == 16 * sizeof(wchar_t) && _wcsnicmp(entry->image.text, L"mako-windows.exe", 16) == 0) job_children(rows, count, rows[at].pid);
  }
  for (at = 0; at < count; at++) {
    ProcessEntry *entry = rows[at].entry;
    if (!rows[at].pid) continue;
    wprintf(L"process %lu %lu %llu %llu %lld %lld ", rows[at].pid, rows[at].parent, (unsigned long long)entry->working_set, (unsigned long long)entry->private_bytes, entry->user.QuadPart + entry->kernel.QuadPart, entry->created.QuadPart);
    print_command(query, &rows[at]);
  }
  HeapFree(GetProcessHeap(), 0, rows);
  HeapFree(GetProcessHeap(), 0, list);
  wprintf(L"done\n");
}

/**
 * The machine as the host asks it, a line in for an answer out. Windows fails for want of commit as well as of
 * memory: every allocation is charged against physical memory and page files together, whether it's used or not, and
 * past that limit it is refused. So both are said. One process answers every reading: starting one on a machine short
 * of memory is what the reading is there to avoid.
 */
static int machine(void) {
  HMODULE ntdll = GetModuleHandleW(L"ntdll.dll");
  QuerySystem system = ntdll ? (QuerySystem)(void *)GetProcAddress(ntdll, "NtQuerySystemInformation") : NULL;
  QueryProcess query = ntdll ? (QueryProcess)(void *)GetProcAddress(ntdll, "NtQueryInformationProcess") : NULL;
  char line[64];
  while (fgets(line, sizeof(line), stdin)) {
    if (strncmp(line, "memory", 6) == 0) {
      MEMORYSTATUSEX memory;
      memory.dwLength = sizeof(memory);
      if (GlobalMemoryStatusEx(&memory)) wprintf(L"memory %llu %llu %llu %llu\n", memory.ullAvailPhys, memory.ullTotalPhys, memory.ullAvailPageFile, memory.ullTotalPageFile);
      else wprintf(L"failed memory %lu\n", GetLastError());
    } else if (strncmp(line, "processes", 9) == 0) {
      print_processes(system, query);
    } else {
      wprintf(L"failed unknown 0\n");
    }
    fflush(stdout);
  }
  return 0;
}

// The Win32 path-only move can follow a replaced junction. Name the source by its handle
// and the destination relative to the verified directory handle. ReplaceIfExists stays zero.
typedef struct { ULONG_PTR status; ULONG_PTR information; } RenameStatus;
typedef LONG (NTAPI *SetInformation)(HANDLE, RenameStatus *, void *, ULONG, ULONG);
typedef ULONG (NTAPI *DosError)(LONG);

static BOOL matches_entry(HANDLE handle, const wchar_t *volume, const wchar_t *index) {
  BY_HANDLE_FILE_INFORMATION info;
  if (!GetFileInformationByHandle(handle, &info)) return FALSE;
  ULONGLONG id = ((ULONGLONG)info.nFileIndexHigh << 32) | info.nFileIndexLow;
  return id && id == _wcstoui64(index, NULL, 10) && info.dwVolumeSerialNumber == _wcstoui64(volume, NULL, 10);
}

// Claims use a protected directory owned by this account, with access only for it and SYSTEM.
// Inspect the open directory rather than changing permissions by name during recovery.
static BOOL private_claim(HANDLE parent) {
  PSID user = user_sid(), owner = NULL;
  PACL acl = NULL;
  PSECURITY_DESCRIPTOR descriptor = NULL;
  if (!user || GetSecurityInfo(parent, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
      &owner, NULL, &acl, NULL, &descriptor) != ERROR_SUCCESS) return FALSE;
  SECURITY_DESCRIPTOR_CONTROL control = 0;
  DWORD revision = 0;
  BOOL valid = owner && IsValidSid(owner) && EqualSid(owner, user) && acl && IsValidAcl(acl) &&
    GetSecurityDescriptorControl(descriptor, &control, &revision) && (control & SE_DACL_PROTECTED);
  for (DWORD i = 0; valid && i < acl->AceCount; i++) {
    ACE_HEADER *header = NULL;
    ACCESS_MASK mask = 0;
    PSID sid = NULL;
    valid = GetAce(acl, i, (LPVOID *)&header) && read_ace(header, &mask, &sid) == ACE_ALLOW &&
      (EqualSid(user, sid) || sid_is(sid, L"S-1-5-18"));
  }
  LocalFree(descriptor);
  return valid;
}

// Supply the protected DACL at creation. Never repair a possibly replaced folder by path.
static int create_claim(const wchar_t *path) {
  LPWSTR sid = NULL;
  PSID user = user_sid();
  if (!user || !ConvertSidToStringSidW(user, &sid)) return 1;
  wchar_t sddl[512];
  swprintf(sddl, 512, L"O:%lsD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;%ls)", sid, sid);
  LocalFree(sid);
  PSECURITY_DESCRIPTOR descriptor = NULL;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, SDDL_REVISION_1, &descriptor, NULL)) return 1;
  SECURITY_ATTRIBUTES security = { (DWORD)sizeof(SECURITY_ATTRIBUTES), descriptor, FALSE };
  BOOL made = CreateDirectoryW(path, &security);
  LocalFree(descriptor);
  if (!made) return 1;
  HANDLE folder = CreateFileW(path, READ_CONTROL | FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL,
    OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  if (folder == INVALID_HANDLE_VALUE) return 1;
  BY_HANDLE_FILE_INFORMATION info = { 0 };
  BOOL verified = private_claim(folder) && GetFileInformationByHandle(folder, &info) &&
    (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && !(info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT);
  if (verified) {
    ULONGLONG id = ((ULONGLONG)info.nFileIndexHigh << 32) | info.nFileIndexLow;
    wprintf(L"%lu:%llu\n", info.dwVolumeSerialNumber, id);
  }
  CloseHandle(folder);
  return verified ? 0 : 1;
}

static BOOL unchanged_claim(HANDLE source, wchar_t **args) {
  BY_HANDLE_FILE_INFORMATION info;
  if (!GetFileInformationByHandle(source, &info)) return FALSE;
  if (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) return TRUE;
  ULONGLONG size = ((ULONGLONG)info.nFileSizeHigh << 32) | info.nFileSizeLow;
  ULONGLONG ticks = ((ULONGLONG)info.ftLastWriteTime.dwHighDateTime << 32) | info.ftLastWriteTime.dwLowDateTime;
  return size == _wcstoui64(args[7], NULL, 10) && ticks == _wcstoui64(args[8], NULL, 10) / 100 + 116444736000000000ULL;
}

static DWORD change_entry(wchar_t **args, BOOL claim, BOOL discard) {
  HMODULE nt = GetModuleHandleW(L"ntdll.dll");
  SetInformation assign = nt ? (SetInformation)(void *)GetProcAddress(nt, "NtSetInformationFile") : NULL;
  DosError convert = nt ? (DosError)(void *)GetProcAddress(nt, "RtlNtStatusToDosError") : NULL;
  if (!assign || !convert) return ERROR_NOT_SUPPORTED;
  const wchar_t *leaf = args[2];
  if (!*leaf || wcspbrk(leaf, L"/\\:") || !wcscmp(leaf, L".") || !wcscmp(leaf, L"..")) return ERROR_INVALID_NAME;
  DWORD share = FILE_SHARE_READ | FILE_SHARE_WRITE;
  HANDLE parent = CreateFileW(args[1], FILE_TRAVERSE | FILE_READ_ATTRIBUTES | (claim ? READ_CONTROL : 0), share, NULL, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, NULL);
  if (parent == INVALID_HANDLE_VALUE) return GetLastError();
  HANDLE source = CreateFileW(args[0], DELETE | FILE_READ_ATTRIBUTES, share, NULL, OPEN_EXISTING,
    FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
  DWORD result = ERROR_INVALID_DATA;
  if (source == INVALID_HANDLE_VALUE) result = GetLastError();
  else {
    if (matches_entry(source, args[3], args[4]) && matches_entry(parent, args[5], args[6]) &&
        (!claim || (private_claim(parent) && unchanged_claim(source, args)))) {
      if (discard) {
        FILE_DISPOSITION_INFO disposition = { TRUE };
        result = SetFileInformationByHandle(source, FileDispositionInfo, &disposition, (DWORD)sizeof(disposition)) ? ERROR_SUCCESS : GetLastError();
        CloseHandle(source);
        CloseHandle(parent);
        return result;
      }
      DWORD bytes = (DWORD)(wcslen(leaf) * sizeof(wchar_t));
      DWORD size = (DWORD)sizeof(FILE_RENAME_INFO) + bytes;
      FILE_RENAME_INFO *name = (FILE_RENAME_INFO *)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, size);
      if (!name) result = ERROR_OUTOFMEMORY;
      else {
        name->RootDirectory = parent;
        name->FileNameLength = bytes;
        memcpy(name->FileName, leaf, bytes);
        RenameStatus outcome = { 0, 0 };
        LONG status = assign(source, &outcome, name, size, 10 /* FileRenameInformation */);
        result = status == 0 ? ERROR_SUCCESS : convert(status);
        HeapFree(GetProcessHeap(), 0, name);
      }
    }
    CloseHandle(source);
  }
  CloseHandle(parent);
  return result;
}

// Restart Manager lists applications for individual files, not directory handles or a whole tree.
// Ask NTFS about each object, including the root. Our own live handle is a positive control:
// an empty or truncated answer never proves absence. No process is opened or asked to release a file.
typedef LONG (NTAPI *QueryInformation)(HANDLE, RenameStatus *, void *, ULONG, ULONG);
typedef struct { ULONG count; ULONG_PTR ids[128]; } FileUsers;
typedef enum { TREE_UNKNOWN, TREE_CLEAR, TREE_HELD } TreeUse;

static HANDLE inspect_handle(const wchar_t *path, DWORD access) {
  return CreateFileW(path, FILE_READ_ATTRIBUTES | access, FILE_SHARE_READ | FILE_SHARE_WRITE,
    NULL, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, NULL);
}

static TreeUse file_users(QueryInformation query, HANDLE file, const wchar_t *path) {
  // NTFS omits the querying file object. Open a separate one to prove the list covers this entry.
  HANDLE control = inspect_handle(path, FILE_READ_DATA);
  if (control == INVALID_HANDLE_VALUE) return TREE_UNKNOWN;
  RenameStatus io = { 0 };
  FileUsers users = { 0 };
  // FileProcessIdsUsingFileInformation (47).
  LONG status = query(file, &io, &users, (ULONG)sizeof(users), 47);
  CloseHandle(control);
  if (status != 0 || io.status != 0 ||
      !users.count || users.count > _countof(users.ids) ||
      io.information < offsetof(FileUsers, ids) + users.count * sizeof(ULONG_PTR) ||
      io.information > sizeof(users)) return TREE_UNKNOWN;
  for (ULONG i = 0; i < users.count; i++)
    if (users.ids[i] != GetCurrentProcessId()) return TREE_HELD;
  return TREE_CLEAR;
}

// A name walk misses alternate data streams. Keep the tree if one exists or the list is incomplete.
static BOOL default_stream_only(const wchar_t *path, BOOL directory) {
  WIN32_FIND_STREAM_DATA stream;
  HANDLE search = FindFirstStreamW(path, FindStreamInfoStandard, &stream, 0);
  if (search == INVALID_HANDLE_VALUE) return directory && GetLastError() == ERROR_HANDLE_EOF;
  BOOL only = !directory && !wcscmp(stream.cStreamName, L"::$DATA") &&
    !FindNextStreamW(search, &stream) && GetLastError() == ERROR_HANDLE_EOF;
  FindClose(search);
  return only;
}

#define TREE_PATH 32768
typedef struct { ULONGLONG index, size; LONGLONG change, write; } TreeStamp;
typedef struct {
  QueryInformation query;
  TreeStamp *entries;
  size_t capacity, count, position;
  BOOL comparing;
} TreeScan;

// Names and directory structure stay watched across both walks. A changed identity or write
// stamp, missing entry or different enumeration order cancels a second walk.
static BOOL same_entry(TreeScan *scan, HANDLE file, const BY_HANDLE_FILE_INFORMATION *info) {
  FILE_BASIC_INFO times;
  if (!GetFileInformationByHandleEx(file, FileBasicInfo, &times, (DWORD)sizeof(times))) return FALSE;
  TreeStamp stamp = {
    ((ULONGLONG)info->nFileIndexHigh << 32) | info->nFileIndexLow,
    ((ULONGLONG)info->nFileSizeHigh << 32) | info->nFileSizeLow,
    times.ChangeTime.QuadPart, times.LastWriteTime.QuadPart
  };
  if (scan->comparing) {
    if (scan->position >= scan->count) return FALSE;
    const TreeStamp *saved = &scan->entries[scan->position++];
    return saved->index == stamp.index && saved->size == stamp.size &&
      saved->change == stamp.change && saved->write == stamp.write;
  }
  if (scan->count >= 500000) return FALSE;
  if (scan->count == scan->capacity) {
    size_t capacity = scan->capacity ? scan->capacity * 2 : 128;
    TreeStamp *entries = realloc(scan->entries, capacity * sizeof(TreeStamp));
    if (!entries) return FALSE;
    scan->entries = entries;
    scan->capacity = capacity;
  }
  scan->entries[scan->count++] = stamp;
  return TRUE;
}

static TreeUse tree_entry(TreeScan *scan, wchar_t *path, size_t length, unsigned depth, BOOL directory, BOOL root);

static TreeUse tree_children(TreeScan *scan, wchar_t *path, size_t length, unsigned depth) {
  if (length + 3 > TREE_PATH) return TREE_UNKNOWN;
  path[length] = L'\\';
  path[length + 1] = L'*';
  path[length + 2] = 0;
  WIN32_FIND_DATAW entry;
  HANDLE search = FindFirstFileW(path, &entry);
  if (search == INVALID_HANDLE_VALUE) return TREE_UNKNOWN;
  TreeUse result = TREE_UNKNOWN;
  for (BOOL found = TRUE; ; found = FindNextFileW(search, &entry)) {
    if (!found) {
      if (GetLastError() == ERROR_NO_MORE_FILES) result = TREE_CLEAR;
      break;
    }
    if (!wcscmp(entry.cFileName, L".") || !wcscmp(entry.cFileName, L"..")) continue;
    size_t size = wcslen(entry.cFileName);
    if (!size || length + size + 2 > TREE_PATH || (entry.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) break;
    memcpy(path + length + 1, entry.cFileName, (size + 1) * sizeof(wchar_t));
    TreeUse child = tree_entry(scan, path, length + size + 1, depth + 1, (entry.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0, FALSE);
    if (child != TREE_CLEAR) {
      result = child;
      break;
    }
  }
  FindClose(search);
  return result;
}

static TreeUse inspect_entry(TreeScan *scan, wchar_t *path, size_t length, unsigned depth, BOOL directory, HANDLE file) {
  BY_HANDLE_FILE_INFORMATION info;
  if (!GetFileInformationByHandle(file, &info) || !same_entry(scan, file, &info)) return TREE_UNKNOWN;
  TreeUse use = file_users(scan->query, file, path);
  if (use != TREE_CLEAR) return use;
  if (!default_stream_only(path, directory)) return TREE_UNKNOWN;
  return directory ? tree_children(scan, path, length, depth) : TREE_CLEAR;
}

// NTFS can deliver a delayed last-write notification on the first read of a newly written
// file. Only that signal permits one complete reinspection, with the same root still pinned.
static TreeUse watch_tree(TreeScan *scan, wchar_t *path, unsigned depth, HANDLE file) {
  size_t length = wcslen(path);
  HANDLE names = FindFirstChangeNotificationW(path, TRUE, FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME |
    FILE_NOTIFY_CHANGE_ATTRIBUTES | FILE_NOTIFY_CHANGE_SIZE | FILE_NOTIFY_CHANGE_SECURITY);
  if (names == INVALID_HANDLE_VALUE) return TREE_UNKNOWN;
  HANDLE writes = FindFirstChangeNotificationW(path, TRUE, FILE_NOTIFY_CHANGE_LAST_WRITE);
  TreeUse result = TREE_UNKNOWN;
  if (writes != INVALID_HANDLE_VALUE) {
    result = inspect_entry(scan, path, length, depth, TRUE, file);
    DWORD signal = WaitForSingleObject(writes, 0);
    if (result == TREE_CLEAR && signal != WAIT_TIMEOUT) {
      if (signal != WAIT_OBJECT_0 || WaitForSingleObject(names, 0) != WAIT_TIMEOUT || !FindNextChangeNotification(writes))
        result = TREE_UNKNOWN;
    }
    if (result == TREE_CLEAR && signal == WAIT_OBJECT_0) {
      path[length] = 0;
      scan->comparing = TRUE;
      result = inspect_entry(scan, path, length, depth, TRUE, file);
      if (scan->position != scan->count) result = TREE_UNKNOWN;
    }
    if (result == TREE_CLEAR && (WaitForSingleObject(names, 0) != WAIT_TIMEOUT || WaitForSingleObject(writes, 0) != WAIT_TIMEOUT))
      result = TREE_UNKNOWN;
    FindCloseChangeNotification(writes);
  }
  FindCloseChangeNotification(names);
  return result;
}

// Pin each directory against rename as we descend. Refuse junctions even above the root.
// A subtree change during enumeration invalidates the answer, including a notification overflow.
static TreeUse tree_entry(TreeScan *scan, wchar_t *path, size_t length, unsigned depth, BOOL directory, BOOL root) {
  if (depth > 192) return TREE_UNKNOWN;
  wchar_t *next = root ? wcschr(path + length, L'\\') : NULL;
  if (next) *next = 0;
  HANDLE file = inspect_handle(path, next ? FILE_TRAVERSE : FILE_READ_DATA);
  if (file == INVALID_HANDLE_VALUE) return GetLastError() == ERROR_SHARING_VIOLATION ? TREE_HELD : TREE_UNKNOWN;
  BY_HANDLE_FILE_INFORMATION info;
  TreeUse result = TREE_UNKNOWN;
  if (GetFileInformationByHandle(file, &info) && !(info.dwFileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_OFFLINE)) &&
      ((info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0) == directory) {
    if (next) {
      *next = L'\\';
      result = tree_entry(scan, path, (size_t)(next - path) + 1, depth + 1, TRUE, TRUE);
    } else if (root) result = watch_tree(scan, path, depth, file);
    else result = inspect_entry(scan, path, length, depth, directory, file);
  }
  CloseHandle(file);
  return result;
}

static int tree_use(const wchar_t *root) {
  HMODULE nt = GetModuleHandleW(L"ntdll.dll");
  QueryInformation query = nt ? (QueryInformation)(void *)GetProcAddress(nt, "NtQueryInformationFile") : NULL;
  size_t size = wcslen(root);
  if (!query || size < 4 || size + 5 > TREE_PATH || root[1] != L':' || root[2] != L'\\' ||
      wcspbrk(root + 3, L"/:") || root[size - 1] == L'\\') return 1;
  for (const wchar_t *part = root + 3; part; ) {
    size_t n = wcscspn(part, L"\\");
    if (!n || part[n - 1] == L'.' || part[n - 1] == L' ') return 1;
    part = part[n] ? part + n + 1 : NULL;
  }
  wchar_t drive[] = { root[0], L':', L'\\', 0 }, system[32];
  if (GetDriveTypeW(drive) != DRIVE_FIXED || !GetVolumeInformationW(drive, NULL, 0, NULL, NULL, NULL, system, _countof(system)) ||
      wcscmp(system, L"NTFS")) return 1;
  wchar_t *path = malloc(TREE_PATH * sizeof(wchar_t));
  if (!path) return 1;
  memcpy(path, L"\\\\?\\", 4 * sizeof(wchar_t));
  memcpy(path + 4, root, (size + 1) * sizeof(wchar_t));
  TreeScan scan = { 0 };
  scan.query = query;
  TreeUse result = tree_entry(&scan, path, 7, 0, TRUE, TRUE);
  free(scan.entries);
  free(path);
  if (result == TREE_UNKNOWN) return 1;
  wprintf(L"%ls\ndone\n", result == TREE_CLEAR ? L"clear" : L"held");
  return 0;
}

int wmain(int argc, wchar_t **argv) {
  if (argc == 2 && wcscmp(argv[1], L"watch-network") == 0) return watch_network();
  // Paths go out as UTF-8, whatever the console's code page.
  if (argc >= 4 && wcscmp(argv[1], L"run-in-job") == 0) return run_in_job();
  _setmode(_fileno(stdout), _O_U8TEXT);
  if (argc == 3 && wcscmp(argv[1], L"create-claim") == 0) return create_claim(argv[2]);
  if ((argc == 9 && wcscmp(argv[1], L"publish-at") == 0) ||
      (argc == 11 && (wcscmp(argv[1], L"claim-at") == 0 || wcscmp(argv[1], L"remove-at") == 0))) {
    wprintf(L"!");
    fflush(stdout);
    if (getchar() != '!') return 2;
    wprintf(L"%lu\n", change_entry(argv + 2, argc == 11, wcscmp(argv[1], L"remove-at") == 0));
    return 0;
  }
  if (argc >= 2 && wcscmp(argv[1], L"sid") == 0) return print_sid();
  if (argc == 2 && wcscmp(argv[1], L"machine") == 0) return machine();
  if (argc == 3 && wcscmp(argv[1], L"tree-use") == 0) return tree_use(argv[2]);
  if (argc == 3 && wcscmp(argv[1], L"holders") == 0) return holders(argv[2]);
  if (argc >= 3 && wcscmp(argv[1], L"secure-pipe") == 0) {
    for (int at = 2; at < argc; at++) secure_pipe(argv[at]);
    return 0;
  }
  if (argc == 3 && wcscmp(argv[1], L"trusted") == 0 && wcscmp(argv[2], L"-") == 0) {
    trusted_from_stdin();
    return 0;
  }
  if (argc >= 3 && wcscmp(argv[1], L"trusted") == 0) {
    for (int at = 2; at < argc; at++) trusted(argv[at]);
    return 0;
  }
  fwprintf(stderr, L"usage: mako-windows sid | machine | publish-at <from> <parent> <leaf> <source-dev> <source-ino> <parent-dev> <parent-ino> | holders <path> | secure-pipe <pipe>... | trusted <path>... | trusted -\n");
  return 2;
}
