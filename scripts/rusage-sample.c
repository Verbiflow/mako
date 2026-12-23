#include <errno.h>
#include <libproc.h>
#include <mach/mach_time.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>

/* CPU time, disk bytes, memory and wakeups of each pid, as JSON: what the footprint bench reads of processes it started
   and what the resource census reads of every process Mako runs. Reading another process's usage needs no task port:
   nothing is attached or paused. */
int main(int argc, char **argv) {
  if (argc < 2 || argc > 129) return 2;
  mach_timebase_info_data_t base;
  mach_timebase_info(&base);
  printf("[");
  for (int i = 1; i < argc; i++) {
    char *end;
    errno = 0;
    long pid = strtol(argv[i], &end, 10);
    if (errno || *end || pid < 1 || pid > 2147483647) return 2;
    struct rusage_info_v4 info = {0};
    int result = proc_pid_rusage((int)pid, RUSAGE_INFO_V4, (rusage_info_t *)&info);
    if (i > 1) printf(",");
    if (result != 0) {
      printf("{\"pid\":%ld,\"error\":%d}", pid, errno);
      continue;
    }
    /* Asked without a buffer, the kernel says how much it might need; the list itself says how many are open. */
    int fds = proc_pidinfo((int)pid, PROC_PIDLISTFDS, 0, NULL, 0);
    if (fds > 0) {
      void *list = malloc((size_t)fds);
      fds = list ? proc_pidinfo((int)pid, PROC_PIDLISTFDS, 0, list, fds) : -1;
      free(list);
    }
    /* Times are in mach ticks, nanoseconds only on Intel. */
    unsigned long long cpu = (info.ri_user_time + info.ri_system_time) * base.numer / base.denom;
    printf("{\"pid\":%ld,\"cpuNs\":%llu,\"diskReadBytes\":%llu,\"diskWriteBytes\":%llu,\"logicalWriteBytes\":%llu,\"physicalFootprintBytes\":%llu,\"peakPhysicalFootprintBytes\":%llu,\"idleWakeups\":%llu,\"interruptWakeups\":%llu,\"descriptors\":%d}",
      pid, cpu,
      (unsigned long long)info.ri_diskio_bytesread,
      (unsigned long long)info.ri_diskio_byteswritten,
      /* What macOS's own disk write reports count: file-backed memory dirtied, a temporary file's too. */
      (unsigned long long)info.ri_logical_writes,
      (unsigned long long)info.ri_phys_footprint,
      (unsigned long long)info.ri_lifetime_max_phys_footprint,
      /* Wakeups from idle: a timer or a poll that fires often costs the package's sleep, beyond its CPU time. */
      (unsigned long long)info.ri_pkg_idle_wkups,
      (unsigned long long)info.ri_interrupt_wkups,
      /* Open descriptors: a reader that never closes what it opened shows here first. */
      fds < 0 ? -1 : fds / (int)PROC_PIDLISTFD_SIZE);
  }
  printf("]\n");
  return 0;
}
