#!/bin/zsh
# The ticket of the project's shared stand: one Docker stack (config section "stand") that tasks take in turn instead
# of each building its own. The plugin holds the ticket and calls the project's commands (scripts/stand.js fills their
# placeholders); what the commands do is the project's.
#
# usage: stand.sh take [--wt <dir>]       - wait for the ticket in the queue and HOLD it: this process is the holder
#                                           and keeps running until release (start it with run_in_background; the
#                                           line "ticket taken by <wt>" says it is yours). Refused (69) while the
#                                           stand is not up (its status command fails); nothing is held then.
#        stand.sh deploy [<wt>]           - the holder's worktree only: the project's deploy {wt} in a medium slot
#        stand.sh reset                   - the holder's worktree only: the project's reset
#        stand.sh release [--force]       - the holder's worktree only (--force: the coordinator, any worktree, written
#                                           to the journal): reset while still held, then the ticket is free
#        stand.sh status [--target <ref-or-sha>] - the stand (its status command), the ticket (holder, since when, how long),
#                                           the queue
#        stand.sh up | down [--force]     - the coordinator: the project's up / down (down refused while held)
#        stand.sh image-diff --base <ref> [--wt <dir>]
#                                         - do the worktree's commits since <ref> touch the stand's image files
#                                           (stand.imageFiles)? exit 0 no (the stand fits), 1 yes (own stack), 2 error
# The worktree is the argument of deploy or --wt, else the nearest directory with .git above the working directory.
# The project config is the one found from the directory stand.sh is called in (or $CODIS_AGENTS_CONFIG), never the
# worktree's: one config for every command of a call; take, deploy and status print its path ("project config <path>").
# deploy, reset and release for another worktree than the holder's are refused (77): "the ticket is held by <wt>". This
# guards against mistakes of cooperating agents (a wrong worktree, a stale holder), not against a hostile one.
#
# How the ticket works (the memory slots of slots.zsh, one class more):
#  * Exactly one ticket: <SLOTS_DIR>/stand.lock, held by the holder process itself with zsystem flock (fcntl) - the
#    process dies (kill -9 too), the kernel drops the lock. <SLOTS_DIR>/stand.lock.who says who holds it:
#    "stand <pid> <acquire> <request> <worktree>" (the first two fields as in a slot's .who, so
#    role-leftovers-check.js names the ticket next to the holder; the holder's cwd is its worktree, so the post-check
#    finds and stops it).
#  * Waiters queue with the tickets of slots.zsh (class stand, own queue, shared numbers; a stand ticket never counts as
#    "the other queue" of medium/heavy) and say "waiting for the stand ticket <project>, position N in queue" at least
#    every SLOT_SAY s. A dead waiter's ticket is removed by the next waiter, or by free release when it recovers that
#    waiter's unfinished registration.
#  * The project's reset runs before the ticket is given (the previous holder may have died without one) and at
#    release, both while the ticket is held. A failing reset at issue gives no ticket.
#  * No idle limit: a limit without data would be a guess. The ticket is freed by release, by the holder's death, by
#    the leftovers post-check at the end of a task and by release --force; how long it was held is in status and in
#    the journal.
#  * The stand holds no memory slot (its memory is the stand's own, fixed ceiling, stand.memLimitMB); deploy runs in a
#    medium slot (an archive and a restart, no image build).
#  * Journal (slots.zsh, v1): one line per hold with class "stand", slot 1, kind = release | force | term (stopped by a
#    signal, rc 143) | dead (found dead by the next holder or a release; release time = when found, rc "-") |
#    refused (the reset or status failed at issue) | waiting (stopped before it got the ticket, acquire "-").
H=${0:A:h}
# The project config of this call: found once, from the directory stand.sh is called in (config.js find:
# $CODIS_AGENTS_CONFIG, $CLAUDE_PROJECT_DIR, the nearest .claude/codis-agents.json upwards), and pinned as an absolute
# path for every command of the call, the slots included. take changes into the holder's worktree, whose branch may
# carry a config with another stand section: without the pin its status after the queue and its reset ran with that.
_st_cfgf=$(node "$H/config.js" path 2>/dev/null) && export CODIS_AGENTS_CONFIG=$_st_cfgf
source "$H/stand-registration.zsh"
setopt extendedglob
cmd=$1; shift 2>/dev/null
OPT_WT= OPT_TARGET= OPT_FORCE=0 POS=()
# These inputs come from the trusted adapter, outside the role request.
ST_PARENT=${CODIS_STAND_PARENT:-}
ST_PID=${CODIS_STAND_PID:-}
ST_ACQUIRED=${CODIS_STAND_ACQUIRED:-}
ST_STATUS=${CODIS_STAND_STATUS:-}
ST_TASK_CONTEXT=${CODIS_STAND_TASK_CONTEXT:-}
unset CODIS_STAND_PARENT CODIS_STAND_PID CODIS_STAND_ACQUIRED CODIS_STAND_STATUS CODIS_STAND_TASK_CONTEXT
[[ -z $ST_STATUS || ( $cmd == status && $ST_STATUS == 1 ) ]] || exit 64
while (( $# )); do
  case $1 in
    --wt) (( $# >= 2 )) || exit 64; OPT_WT=$2; shift 2 ;;
    --target) (( $# >= 2 )) && [[ -n $2 ]] || exit 64; OPT_TARGET=$2; shift 2 ;;
    --force) OPT_FORCE=1; shift ;;
    --managed) exit 64 ;;
    *) POS+=( "$1" ); shift ;;
  esac
done
if [[ -n $ST_PARENT ]]; then
  [[ $cmd == take && $ST_PARENT == <1-> ]] || exit 64
  trap '' PIPE
fi
if [[ -n $ST_PID || -n $ST_ACQUIRED || $cmd == deploy-pinned ]]; then
  [[ ( $cmd == reset || $cmd == release || $cmd == deploy-pinned ) && $OPT_FORCE == 0 &&
     $ST_PID == <1-> && $ST_ACQUIRED == <->.<-> ]] || exit 64
fi
if [[ $cmd == take || $cmd == release || $cmd == reset ]]; then
  _st_load_registration || { print -u2 "stand: registration modules unavailable"; exit 73; }
fi
source "$H/slots.zsh" || exit $?
ST_ADAPTER=$(node "$H/stand.js" check --report-codis 2>&1) || { print -u2 -r -- "$ST_ADAPTER"; exit 78 }
PROJECT=$(node "$H/stand.js" get project)
MEMLIM=$(node "$H/stand.js" get memLimitMB)
STCWD=$(node "$H/stand.js" get cwd)   # stand.cwd, or repoDir without it: where the project's commands run
LOCK=$SLOTS_DIR/stand.lock WHO=$SLOTS_DIR/stand.lock.who REL=$SLOTS_DIR/stand.release
OP_LOCK=$SLOTS_DIR/stand.operation.lock
ENTRY_LOCK=$SLOTS_DIR/stand.entry.lock RESET_LOCK=$SLOTS_DIR/stand.reset.lock
mkdir -p $SLOTS_DIR/queue
: >> $LOCK; : >> $SLOTS_DIR/admit.lock; : >> $SLOTS_DIR/queue.lock; : >> $OP_LOCK
case $cmd in
  take) : >> $ENTRY_LOCK || exit 73 ;;
  reset) : >> $RESET_LOCK || exit 73 ;;
esac

# Keep the adapter's readiness pipe out of project commands and their descendants.
_st_cmd() {
  local c; c=$(node "$H/stand.js" cmd $1 ${2:+--wt} ${2:+"$2"}) || return 78
  if [[ -n $ST_PARENT ]]; then
    ( cd -- "$STCWD" || exit 66; zsh -c "$c" 3>&- )
  elif [[ -n $ST_PID && $cmd == release ]]; then
    ( cd -- "$STCWD" || exit 66; zsh -c "$c" >&2 )
  else
    ( cd -- "$STCWD" || exit 66; zsh -c "$c" )
  fi
}
# Hold the operation lock through reset and the independent proof that its task sources can be retired.
_st_reset() {
  if [[ -n $ST_TASK_CONTEXT ]]; then
    node "$H/stand-task.js" resetting "$ST_TASK_CONTEXT" 3>&- || return $?
    node "$H/stand-codis.js" "$ST_TASK_CONTEXT" 3>&- || return $?
    node "$H/stand-task.js" reset "$ST_TASK_CONTEXT" 3>&-
    return $?
  fi
  if [[ $ST_ADAPTER != codis ]]; then
    _st_cmd reset
  elif [[ -n $ST_PID && $cmd == release ]]; then
    node "$H/stand-task.js" ordinary-reset 3>&- >&2
  else
    node "$H/stand-task.js" ordinary-reset 3>&-
  fi
}
# Is the ticket free right now (a lock attempt in a subshell: its fd closes with it, the holder's lock is untouched).
_st_lockfree() { ( zsystem flock -t 0 -f _f $LOCK ) 2>/dev/null }
# _st_who -> W_PID W_TACQ W_TREQ W_WT from the holder file; 1 when there is none.
_st_who() {
  [[ -f $WHO && ! -L $WHO ]] || return 1
  local record MATCH
  local -a match
  # Read through embedded newlines and keep the path byte-for-byte.
  IFS= read -r -d '' record < "$WHO" && return 1
  local pattern=$'^stand ([1-9][0-9]*) ([0-9]+(\\.[0-9]+)?) ([0-9]+(\\.[0-9]+)?) (.+)\n$'
  [[ $record =~ $pattern && $match[1] == <1-2147483647> ]] || return 1
  W_PID=$match[1] W_TACQ=$match[2] W_TREQ=$match[4] W_WT=$match[6]
}
# held | dead (no lock, a holder file left) | free
_st_state() { if ! _st_lockfree; then print held; elif [[ -s $WHO ]]; then print dead; else print free; fi }
# _st_journal <request> <acquire> <release> <kind> <pid> <rc> <worktree> - one v1 line (slots.zsh format), errors ignored.
_st_journal() {
  [[ -n $SLOT_JOURNAL ]] || return 0
  local line="v1"$'\t'$1$'\t'$2$'\t'$3$'\t'stand$'\t'1$'\t'$4$'\t'$5$'\t'$6$'\t'"${7//[$'\t\n']/ }"$'\t'"stand $PROJECT"
  { syswrite -- "$line"$'\n' >> $SLOT_JOURNAL } 2>/dev/null
  return 0
}
# With admission excluded and the ticket free, reap the prior registration.
_st_reap() {
  [[ ! -e $REL && ! -L $REL ]] || return 75
  _st_prior_registration || return $?
  _st_journal $W_TREQ $W_TACQ $(_slot_now) dead $W_PID - "$W_WT"
}
_st_since() { print -r -- "$(strftime '%Y-%m-%d %H:%M:%S' ${1%.*}), $(( EPOCHSECONDS - ${1%.*} )) s" }
_st_wt() { local w=${1:-$(_slot_wt)}; [[ -d $w ]] || { print -u2 -r -- "stand: no directory $w"; return 66 }; print -r -- ${w:A} }
# _st_need_holder <worktree> - the ticket is held by exactly this worktree, else the refusal (77).
_st_need_holder() {
  if [[ $(_st_state) != held ]] || ! _st_who; then
    print -u2 -r -- "stand: refused - the ticket of $PROJECT is not taken; take it first (stand.sh take, kept running)"; return 77
  fi
  _st_no_managed_records || { print -u2 "stand: could not verify retired owner records"; return 73; }
  [[ $W_WT == $1 ]] && return 0
  print -u2 -r -- "stand: refused - the ticket is held by $W_WT (pid $W_PID), not by $1"; return 77
}

_st_stopped() {
  (( G_STOP )) || [[ -n $ST_PARENT && $sysparams[ppid] != $ST_PARENT ]]
}

# A positive microsecond interval makes zsh report contention as 2 and open
# errors as 1. Probe in a separate process so closing its fd cannot drop our lock.
_st_probe_lock() { ( local fd; zsystem flock -t 0.000001 -i 0.000001 -f fd "$1" ) 2>/dev/null }

# Admission is held while validating the candidate and reading the operation phase.
_st_repeat_take() {
  local pid=$1 acquired=$2 wt=$3
  _st_probe_lock "$LOCK"
  if (( $? != 2 )) || ! _st_who || [[ $W_PID != $pid || $W_TACQ != $acquired || $W_WT != $wt ]] ||
      ! kill -0 "$pid" 2>/dev/null || [[ -e $REL || -L $REL ]]; then
    _st_busy; return
  fi
  _st_probe_lock "$OP_LOCK"
  case $? in
    0) ;;
    2)
      _st_probe_lock "$RESET_LOCK"
      (( $? == 2 )) || { _st_busy; return; } ;;
    *) _st_busy; return ;;
  esac
  print -r -- "stand $PROJECT: this worktree already holds the ticket (pid $pid, since $(_st_since $acquired)); nothing changed"
}

st_take() {
  local wt=$1 out rc qnum= pos=0 why afd opfd entryfd pid acquired t0=$EPOCHSECONDS said=0 registering=0
  local -a registration_created=()
  G_WT=$wt G_GOT=0 G_TREQ=$(_slot_now) G_TACQ= G_QF= SFD= G_STOP=0
  # Finish shell-owned registration and the active reset before acting on a signal.
  trap 'G_STOP=1' INT TERM HUP
  _st_stopped && _st_signal
  print -r -- "stand $PROJECT: project config $CODIS_AGENTS_CONFIG"
  out=$(_st_cmd status 2>&1); rc=$?
  _st_stopped && _st_signal
  if (( rc )); then
    print -u2 -r -- "stand: refused - the stand $PROJECT is not up (status exit $rc)${out:+: $out}. It is brought up by the coordinator (stand.sh up); nothing is held."
    return 69
  fi
  node "$H/stand.js" freshness --gate --wt "$wt" || return $?
  cd -- $wt || return 66            # the holder's cwd is its worktree: the leftovers post-check finds it there
  _st_stopped && _st_signal
  # Both clients number their arrivals without waiting for shared slot admission.
  # The stand entry lock excludes numbering during the publication of a new WHO.
  zsystem flock -t 30 -i 0.1 -f entryfd "$ENTRY_LOCK" || { _st_busy; return; }
  _st_stopped && _st_signal
  if [[ -z $ST_PARENT ]]; then
    _st_probe_lock "$LOCK"; rc=$?
    (( rc == 0 || rc == 2 )) || { _st_busy; return; }
    if (( rc == 2 )) && _st_who && [[ $W_WT == $wt ]]; then
      pid=$W_PID acquired=$W_TACQ
      zsystem flock -u "$entryfd"
      zsystem flock -t 30 -i 0.1 -f afd $SLOTS_DIR/admit.lock || { _st_busy; return; }
      _st_stopped && _st_signal "$afd"
      _st_repeat_take "$pid" "$acquired" "$wt"; rc=$?
      zsystem flock -u "$afd"
      return $rc
    fi
  fi
  _slot_q_take "" stand single "$wt" && { G_QF=$SLOT_QF; qnum=$(( 10#${G_QF:t} )); }
  zsystem flock -u "$entryfd"
  while true; do
    _st_stopped && _st_signal
    if zsystem flock -t 30 -i 0.1 -f afd $SLOTS_DIR/admit.lock; then
      _st_stopped && _st_signal "$afd"
      _slot_q_clean
      # Never wait for stand entry under shared admission: an arriving client
      # can finish numbering independently, and an existing waiter keeps its number.
      if ! zsystem flock -t 0 -f entryfd "$ENTRY_LOCK" 2>/dev/null; then
        zsystem flock -u "$afd"
        sleep $SLOT_POLL
        continue
      fi
      if [[ -z $ST_PARENT ]]; then
        _st_probe_lock "$LOCK"; rc=$?
        if (( rc == 2 )) && _st_who && [[ $W_WT == $wt ]]; then
          if [[ -n $G_QF && -e $G_QF ]]; then
            _st_unlink_registration "$G_QF" || _st_end refused 73 "$afd"
          fi
          zsystem flock -u "$entryfd"
          _st_repeat_take "$W_PID" "$W_TACQ" "$wt"; rc=$?
          zsystem flock -u "$afd"
          return $rc
        fi
      fi
      if [[ -z $G_QF || ! -e $G_QF ]]; then _slot_q_take "$qnum" stand single "$wt" && { G_QF=$SLOT_QF; qnum=$(( 10#${G_QF:t} )); }; fi
      if [[ -z $G_QF ]]; then pos=0 why="no ticket - the queue lock (queue.lock) is busy"
      else
        _slot_q_where $G_QF stand; pos=$SLOT_QPOS
        if (( pos > 1 )); then why="$(( pos - 1 )) ahead"
        elif zsystem flock -t 0 -f SFD $LOCK 2>/dev/null; then
          # Never wait for a stand operation under the shared slot admission lock.
          rc=75
          if zsystem flock -t 0 -f opfd $OP_LOCK 2>/dev/null; then
            _st_reap; rc=$?
          fi
          if (( rc == 75 || rc == 73 )); then
            why="previous stand operation or registration is unconfirmed"
            [[ -z $opfd ]] || zsystem flock -u $opfd
            opfd=
            zsystem flock -u $SFD
            SFD=
          else
            G_TACQ=$(_slot_now) G_GOT=1 registering=1
            _st_register_who "$WHO.tmp" || _st_end refused 73 "$afd"
            registering=0
            _st_stopped && _st_signal "$afd"
            _st_unlink_registration "$G_QF" || _st_end refused 73 "$afd"
            G_QF=
          fi
        elif _st_who; then why="held by $W_WT (pid $W_PID) since $(_st_since $W_TACQ)"
        else why="held"
        fi
      fi
      zsystem flock -u "$entryfd"
      zsystem flock -u $afd
      (( G_GOT )) && break
    else why="admission lock busy"; fi
    if (( EPOCHSECONDS - said >= SLOT_SAY )); then
      print -r -- "waiting for the stand ticket $PROJECT, position $pos in queue ($(( EPOCHSECONDS - t0 )) s): $why"; said=$EPOCHSECONDS
    fi
    sleep $SLOT_POLL
  done
  _st_stopped && _st_signal
  out=$(_st_cmd status 2>&1); rc=$?
  _st_stopped && _st_signal
  (( rc )) && { print -u2 -r -- "stand: refused - the stand $PROJECT went down while waiting (status exit $rc)${out:+: $out}"; _st_end refused 69; }
  node "$H/stand.js" freshness --gate --wt "$wt" || _st_end refused $?
  _st_stopped && _st_signal
  print -r -- "stand $PROJECT: ticket acquired, resetting the stand before it is given"
  _st_reset; rc=$?
  _st_stopped && _st_signal
  if (( ! rc )) && [[ -n $ST_TASK_CONTEXT ]]; then
    node "$H/stand-task.js" issue "$ST_TASK_CONTEXT" 3>&-; rc=$?
  fi
  _st_stopped && _st_signal
  (( rc )) && { print -u2 -r -- "stand: reset failed (exit $rc) - the ticket is not given and is free again"; _st_end refused $rc; }
  until zsystem flock -t 30 -i 0.1 -f afd $SLOTS_DIR/admit.lock; do sleep $SLOT_POLL; done
  _st_stopped && _st_signal "$afd"
  if [[ -n $ST_PARENT ]]; then
    print -r -- "$G_TACQ" >&3 || _st_signal "$afd"
    exec 3>&-
  fi
  zsystem flock -u $opfd
  zsystem flock -u $afd
  print -r -- "stand $PROJECT: ticket taken by $wt (pid $$) at $(strftime '%Y-%m-%d %H:%M:%S' ${G_TACQ%.*}). Deploy: stand.sh deploy; release: stand.sh release. The ticket lives as long as this process."
  until _st_stopped; do sleep 1; done
  _st_signal
}

# A release belongs to the exact owner, including a new take in the same directory.
_st_rel_for() {
  local registration_bytes
  _st_read_registration "$REL" || return 1
  case $registration_bytes in
    "release $1 $2 $3"$'
') RELEASE_KIND=release ;;
    "force $1 $2 $3"$'
') RELEASE_KIND=force ;;
    *) return 1 ;;
  esac
}

# Only the holder removes its release record, before letting a successor in.
_st_end() {
  local reason=$1 rc=$2 admission=${3:-} cleanup=0
  if [[ -n $SFD ]]; then
    if [[ -z $admission ]]; then
      until zsystem flock -t 30 -i 0.1 -f admission $SLOTS_DIR/admit.lock; do sleep $SLOT_POLL; done
    fi
    if (( registering )); then
      _st_rollback_registration || cleanup=73
    elif _st_who && [[ $W_PID == $$ && $W_TACQ == $G_TACQ && $W_WT == $G_WT ]]; then
      if [[ $reason == term ]] && _st_rel_for "$$" "$G_TACQ" "$G_WT"; then
        reason=$RELEASE_KIND rc=0
        _st_unlink_registration "$REL" || cleanup=73
      fi
      if (( ! cleanup )); then _st_unlink_registration "$WHO" || cleanup=73; fi
    else
      cleanup=73
    fi
  fi
  if [[ -n $G_QF ]]; then _st_unlink_registration "$G_QF" || cleanup=73; fi
  if (( cleanup )); then
    print -u2 "stand: could not remove owner records"
    (( rc == 0 )) && rc=$cleanup
  fi
  _st_journal $G_TREQ ${G_TACQ:--} $(_slot_now) "$reason" $$ $rc "$G_WT"
  [[ -n $SFD ]] && zsystem flock -u "$SFD"
  [[ -n $admission ]] && zsystem flock -u "$admission"
  exit $rc
}
_st_signal() {
  if (( G_GOT )); then _st_end term 143 "${1:-}"; fi
  _st_end waiting 143 "${1:-}"
}

_st_current() {
  [[ $(_st_state) == held ]] && _st_who &&
    [[ $W_PID == "$1" && $W_TACQ == "$2" && $W_WT == "$3" ]]
}
_st_busy() { print -u2 "stand: stand operation is busy or unconfirmed - try again"; return 75; }

# Hold the operation lock through pinned deploy and verification. Admission is only for holder identity and locking.
st_pinned() {
  local wt=$1 dir=$2 afd opfd rc
  zsystem flock -t 30 -i 0.1 -f afd "$SLOTS_DIR/admit.lock" || { _st_busy; return; }
  _st_current "$ST_PID" "$ST_ACQUIRED" "$wt" || return 77
  _st_no_managed_records || return 73
  [[ ! -e $REL && ! -L $REL ]] || { _st_busy; return; }
  zsystem flock -t 0 -f opfd "$OP_LOCK" 2>/dev/null || { _st_busy; return; }
  zsystem flock -u "$afd"
  node "$H/stand-deploy.js" prepare "$dir/context.json" || return $?
  _st_current "$ST_PID" "$ST_ACQUIRED" "$wt" || return 77
  node "$H/stand-deploy.js" effect "$dir/context.json"; rc=$?
  [[ ! -f $dir/result.json ]] || cat "$dir/result.json"
  _st_current "$ST_PID" "$ST_ACQUIRED" "$wt" || return 77
  return $rc
}

# Serialize stand operations without holding admission during project code.
st_operation() {
  local wt=$1 force=$2 action=$3 afd opfd resetfd msg= rc pid tacq hwt kind i
  zsystem flock -t 30 -i 0.1 -f afd $SLOTS_DIR/admit.lock || { _st_busy; return; }
  if [[ $(_st_state) != held ]]; then
    if [[ $action != release || -n $ST_PID ]]; then _st_need_holder "$wt"; return 77; fi
    zsystem flock -t 0 -f opfd $OP_LOCK 2>/dev/null || { _st_busy; return; }
    _st_reap; rc=$?
    (( rc == 73 )) && { print -u2 "stand: could not remove dead holder records"; return 73; }
    (( rc == 75 )) && { _st_busy; return; }
    (( rc == 0 )) && msg=" (its holder pid $W_PID of $W_WT had died)"
    print -r -- "stand $PROJECT: the ticket is free$msg"; return 0
  fi
  _st_no_managed_records || { print -u2 "stand: could not verify retired owner records"; return 73; }
  _st_who || { _st_busy; return; }
  if [[ $W_WT != $wt ]] && (( ! force )); then
    print -u2 -r -- "stand: refused - the ticket is held by $W_WT (pid $W_PID), not by $wt (the coordinator: stand.sh release --force)"
    return 77
  fi
  if [[ -n $ST_PID && ( $W_PID != $ST_PID || $W_TACQ != $ST_ACQUIRED ) ]]; then
    print -u2 "stand: refused - the ticket owner changed"; return 77
  fi
  [[ ! -e $REL && ! -L $REL ]] || { _st_busy; return; }
  zsystem flock -t 0 -f opfd $OP_LOCK 2>/dev/null || { _st_busy; return; }
  if [[ $action == reset ]]; then
    zsystem flock -t 0 -f resetfd "$RESET_LOCK" 2>/dev/null || { _st_busy; return; }
    zsystem flock -u $afd
    _st_reset; rc=$?
    until zsystem flock -t 30 -i 0.1 -f afd $SLOTS_DIR/admit.lock; do sleep $SLOT_POLL; done
    zsystem flock -u "$opfd"
    zsystem flock -u "$resetfd"
    zsystem flock -u "$afd"
    return $rc
  fi
  pid=$W_PID tacq=$W_TACQ hwt=$W_WT
  zsystem flock -u $afd
  print -r -- "stand $PROJECT: resetting before the ticket is free"
  _st_reset; rc=$?
  zsystem flock -t 30 -i 0.1 -f afd $SLOTS_DIR/admit.lock || { _st_busy; return; }
  _st_current "$pid" "$tacq" "$hwt" || { _st_busy; return; }
  kind=release
  (( force )) && kind=force
  local -a registration_created=()
  if ! _st_write_registration "$REL" "$kind $pid $tacq $hwt"; then
    _st_rollback_registration
    print -u2 "stand: could not write release record"; return 73
  fi
  kill -TERM $pid 2>/dev/null || { _st_busy; return; }
  zsystem flock -u $opfd
  zsystem flock -u $afd

  # Admission makes removal of this WHO and unlock indivisible to the waiter.
  # A successor may already own the lock and have a release record of its own.
  local confirmed=0
  for i in {1..300}; do
    if zsystem flock -t 0 -f afd $SLOTS_DIR/admit.lock 2>/dev/null; then
      if { [[ ! -e $WHO && ! -L $WHO ]] ||
          { _st_who && [[ $W_PID != $pid || $W_TACQ != $tacq || $W_WT != $hwt ]]; }; } &&
          ! _st_rel_for "$pid" "$tacq" "$hwt"; then confirmed=1; fi
      zsystem flock -u $afd
      (( confirmed )) && break
    fi
    sleep 0.1
  done
  (( confirmed )) || { _st_busy; return; }
  if (( rc )); then
    local message="stand: reset failed at release (exit $rc); the ticket is free, the next take resets again"
    if [[ -n $ST_PID ]]; then print -r -- "$message"; else print -u2 -r -- "$message"; fi
    return $rc
  fi
  print -r -- "stand $PROJECT: released${${force:#0}:+ (--force)} by $wt; held by $hwt for $(( EPOCHSECONDS - ${tacq%.*} )) s"
}

st_status() {
  local out rc f afd t n=0 lines=()
  out=$(_st_cmd status 2>&1); rc=$?
  if [[ -n $ST_STATUS ]]; then
    # Keep project output and paths out of the adapter snapshot. Admission
    # makes the owner and its removal from the queue visible together.
    node "$H/stand.js" freshness >/dev/null
    zsystem flock -t 30 -i 0.1 -f afd $SLOTS_DIR/admit.lock || { _st_busy; return; }
    _st_probe_lock "$LOCK"
    if (( $? == 2 )) && _st_who; then print -r -- "owner $W_PID"; fi
  else
    print -r -- "stand $PROJECT: $( (( rc )) && print -r -- "down (status exit $rc)" || print up )${MEMLIM:+, memory limit $MEMLIM MB}"
    [[ -n $out ]] && print -r -- "  ${out//$'\n'/$'\n'  }"
    node "$H/stand.js" freshness ${OPT_TARGET:+--target} ${OPT_TARGET:+"$OPT_TARGET"}
    print -r -- "project config $CODIS_AGENTS_CONFIG"
    case $(_st_state) in
      held) if _st_who; then print -r -- "ticket: held by $W_WT (pid $W_PID) since $(_st_since $W_TACQ)"; else print -r -- "ticket: held (holder file not written yet)"; fi ;;
      dead) _st_who; print -r -- "ticket: free (its holder pid $W_PID of $W_WT died; the next take resets the stand first)" ;;
      *) print -r -- "ticket: free" ;;
    esac
  fi
  for f in $SLOTS_DIR/queue/<->(N); do
    t=( ${(s: :)$(<$f)} )
    [[ $t[1] == stand && $t[2] == <1-2147483647> ]] && kill -0 $t[2] 2>/dev/null || continue
    # Match the queue writer as cleanup does, without removing stale records.
    [[ -n $t[3] && "$(_slot_pstart $t[2])" == "$t[3]" ]] || continue
    (( ++n ))
    if [[ -n $ST_STATUS ]]; then
      print -r -- "queue $t[2] $n ${f:t}"
    else
      lines+=( "$n. ${(j: :)t[5,-1]} (pid $t[2], ticket ${f:t})" )
    fi
  done
  if [[ -n $ST_STATUS ]]; then
    zsystem flock -u "$afd"
  elif (( n )); then
    print -r -- "queue: $n waiting: ${(pj:\n                  :)lines}"
  else
    print -r -- "queue: empty"
  fi
  return 0
}

case $cmd in
  take) W=$(_st_wt "$OPT_WT") || exit $?; st_take "$W"; exit $? ;;
  reset) W=$(_st_wt "$OPT_WT") || exit $?; st_operation "$W" 0 reset; exit $? ;;
  release) W=$(_st_wt "$OPT_WT") || exit $?; st_operation "$W" $OPT_FORCE release; exit $? ;;
  deploy-pinned)
    W=$(_st_wt "$OPT_WT") || exit $?
    [[ -n $CODIS_SLOT_HELD && ${#POS} == 1 && -d $POS[1] ]] || exit 64
    # The channel supplies stdin only once this group's slot marker has been published.
    cat > "$POS[1]/context.json" || exit 73
    _slot_nested medium st_pinned "$W" "$POS[1]"
    exit $? ;;
  deploy)
    W=$(_st_wt "${POS[1]:-$OPT_WT}") || exit $?
    _st_need_holder "$W" || exit $?
    c=$(node "$H/stand.js" cmd deploy --wt "$W") || exit 78
    print -r -- "stand $PROJECT: deploy of $W, project config $CODIS_AGENTS_CONFIG"
    cd -- $W || exit 66
    # Lock only after acquiring medium so a queued CLI deploy cannot keep a pinned deploy from running.
    SLOT_LABEL="stand deploy ${W:t}" slot_run medium zsh -c '
      zmodload zsh/system || exit 73
      zsystem flock -t 0 -f opfd "$5" 2>/dev/null && [[ ! -e $6 && ! -L $6 ]] || {
        print -u2 "stand: stand operation is busy or unconfirmed - try again"
        exit 75
      }
      if [[ $7 == codis ]]; then
        node "$3/stand-task.js" ordinary-check || exit $?
      fi
      node "$3/stand.js" freshness --gate --wt "$4" || exit $?
      cd -- "$1" || exit 66
      # The slot signals the whole group. Keep the lock owner waiting while the
      # project handles the signal, and let an exec in the template replace only its subshell.
      trap ":" INT TERM HUP
      (
        trap - INT TERM HUP
        if [[ $7 == codis ]]; then
          exec node "$3/stand-task.js" ordinary-effect "$2" "$0" "$@"
        fi
        eval "$2"
      )
      exit $?
    ' stand-deploy "$STCWD" "$c" "$H" "$W" "$OP_LOCK" "$REL" "$ST_ADAPTER"
    exit $? ;;
  status) st_status; exit $? ;;
  up)
    if [[ $ST_ADAPTER == codis ]]; then
      zsystem flock -t 0 -f opfd "$OP_LOCK" 2>/dev/null || { _st_busy; exit $?; }
      c=$(node "$H/stand.js" cmd up) || exit 78
      ( cd -- "$STCWD" || exit 66; node "$H/stand-task.js" ordinary-effect "$c" )
      exit $?
    fi
    _st_cmd up; exit $? ;;
  down)
    if [[ $(_st_state) == held ]] && (( ! OPT_FORCE )); then _st_who; print -u2 -r -- "stand: refused - the ticket is held by $W_WT (pid $W_PID); down --force to take the stand down anyway"; exit 77; fi
    _st_cmd down; exit $? ;;
  image-diff) exec node "$H/stand.js" image-diff ${OPT_WT:+--wt} ${OPT_WT:+"$OPT_WT"} "${POS[@]}" ;;
  *) print -u2 "usage: stand.sh take|deploy [<wt>]|reset|release [--force]|status|up|down [--force]|image-diff --base <ref> [--wt <dir>]"; exit 64 ;;
esac
