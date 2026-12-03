#!/usr/bin/env bash
# T0: sample the live PlayBridge `--host` JVMs, read-only. Each hosts many matches, one Forge server
# (one listening socket) a match. Never attaches to a JVM: /proc/<pid>/{stat,smaps_rollup,status},
# its fd links and /proc/net/tcp{,6}, plus jstat, which reads the hsperfdata mmap file (no attach,
# no GC). Never touches fifos under the play dir.
# Usage: t0-sample.sh <out.tsv> [interval_s=30] [duration_s=14400]
set -u
out=$1; iv=${2:-30}; dur=${3:-14400}
JSTAT=${JSTAT:-jstat}
tck=$(getconf CLK_TCK)
[ -s "$out" ] || printf 'ts\tpid\tkind\thost\tage_s\tcpu_s\trss_kb\tpss_kb\tthreads\tlisteners\theap_used_kb\told_used_kb\tygc\tygct\tfgc\tfgct\tgct\tloadavg1\n' > "$out"
end=$(( $(date +%s) + dur ))
boot=$(awk '/btime/{print $2}' /proc/stat)
# The pid's TCP sockets in state 0A (LISTEN): its fd links' socket inodes against /proc/net/tcp{,6}.
listeners() {
  find "/proc/$1/fd" -maxdepth 1 -lname 'socket:*' -printf '%l\n' 2>/dev/null | tr -dc '0-9\n' |
    awk 'FILENAME=="-"{if($1!="")want[$1]=1;next} FNR>1 && $4=="0A" && ($10 in want){n++} END{print n+0}' - /proc/net/tcp /proc/net/tcp6
}
while [ "$(date +%s)" -lt "$end" ]; do
  ts=$(date -u +%FT%TZ); la=$(cut -d' ' -f1 /proc/loadavg)
  for p in $(pgrep -f '[P]layBridge'); do
    cmd=$(tr '\0' ' ' < /proc/$p/cmdline 2>/dev/null) || continue
    case $cmd in */cardtable-play/*) kind=prod;; *cardtable-ppe*) kind=ppe;; */jvm-tmp*) kind=agent;; *) kind=other;; esac
    host=$(sed -nE 's/.* --host ([^ ]+).*/\1/p' <<<"$cmd")
    [ -n "$host" ] || host=$(grep -oE '/h-[0-9a-f]{12}/' <<<"$cmd" | head -1 | tr -d /)
    read -r ut st start < <(awk '{print $14, $15, $22}' /proc/$p/stat 2>/dev/null) || continue
    cpu=$(awk -v a=$ut -v b=$st -v t=$tck 'BEGIN{printf "%.2f",(a+b)/t}')
    age=$(( $(date +%s) - boot - start / tck ))
    rss=$(awk '/^Rss:/{print $2}' /proc/$p/smaps_rollup 2>/dev/null)
    pss=$(awk '/^Pss:/{print $2}' /proc/$p/smaps_rollup 2>/dev/null)
    thr=$(awk '/^Threads:/{print $2}' /proc/$p/status 2>/dev/null)
    lis=$(listeners "$p")
    g=$("$JSTAT" -gc "$p" 2>/dev/null | tail -1)
    # jstat -gc (21): S0C S1C S0U S1U EC EU OC OU MC MU CCSC CCSU YGC YGCT FGC FGCT CGC CGCT GCT
    read -r heap old ygc ygct fgc fgct gct < <(awk 'NF{printf "%.0f %.0f %s %s %s %s %s\n",$3+$4+$6+$8,$8,$13,$14,$15,$16,$19}' <<<"$g")
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$ts" "$p" "$kind" "${host:-?}" "$age" "$cpu" "$rss" "$pss" "$thr" "$lis" "$heap" "$old" "$ygc" "$ygct" "$fgc" "$fgct" "$gct" "$la" >> "$out"
  done
  sleep "$iv"
done
