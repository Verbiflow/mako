#include <libproc.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

/* Runs WRITTEN_BY_REAL with these arguments in its place, and appends to WRITTEN_BY_LOG what that process wrote: logical
   bytes, the bytes it sent to the disk, then its arguments, tab separated. A bench sets it as the program a library
   starts (Git), whose own processes the bench's count of itself never takes in. The usage is read before the process is
   reaped, while the kernel still holds it. */
int main(int argc, char **argv) {
  const char *real = getenv("WRITTEN_BY_REAL"), *log = getenv("WRITTEN_BY_LOG");
  if (!real || !log) return 127;
  pid_t pid = fork();
  if (pid < 0) return 127;
  if (pid == 0) {
    argv[0] = (char *)real;
    execv(real, argv);
    _exit(127);
  }
  siginfo_t info;
  if (waitid(P_PID, pid, &info, WEXITED | WNOWAIT) != 0) return 127;
  struct rusage_info_v4 usage = {0};
  int read = proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t *)&usage);
  int status = 0;
  waitpid(pid, &status, 0);
  FILE *out = fopen(log, "a");
  if (out) {
    fprintf(out, "%llu\t%llu", read == 0 ? usage.ri_logical_writes : 0ULL, read == 0 ? usage.ri_diskio_byteswritten : 0ULL);
    for (int i = 1; i < argc; i++) fprintf(out, "\t%s", argv[i]);
    fprintf(out, "\n");
    fclose(out);
  }
  return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
}
