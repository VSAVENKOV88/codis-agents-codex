# Registration for the ordinary stand ticket.
# Registration writes and removals must finish in the process holding admission.
_st_load_registration() {
  zmodload -F zsh/files b:zf_mv b:zf_rm && zmodload -F zsh/stat b:zstat
}
_st_rename_registration() { builtin zf_mv -f -- "$1" "$2"; }
_st_unlink_registration() {
  # zf_rm -f can report success for a directory left in place.
  [[ ! -d $1 ]] && builtin zf_rm -f -- "$1" && [[ ! -e $1 && ! -L $1 ]]
}

# The caller keeps the names it created until publication commits or rollback runs.
_st_write_registration() {
  setopt localoptions nomultibyte
  local fd bytes result record="$2"$'\n'
  sysopen -w -o creat,excl,cloexec -m 0600 -u fd "$1" || return 73
  registration_created+=( "$1" )
  syswrite -c bytes -o "$fd" -- "$record"
  result=$?
  exec {fd}>&-
  (( result == 0 && bytes == ${#record} ))
}
_st_register_who() {
  _st_write_registration "$1" "stand $$ $G_TACQ $G_TREQ $G_WT" &&
    _st_rename_registration "$1" "$WHO"
}
_st_rollback_registration() {
  local entry
  for entry in "${(@Oa)registration_created}"; do
    _st_unlink_registration "$entry" || return 73
  done
}

# Preserve the final LF and validate the raw bytes of uncommitted records.
_st_read_registration() {
  local -A info
  [[ -f $1 && ! -L $1 ]] &&
    builtin zstat -H info -- "$1" && [[ $info[nlink] == 1 ]] || return 73
  registration_bytes=$(cat -- "$1" && print -rn .) || return 73
  registration_bytes=${registration_bytes%.}
}
_st_read_staged_who() {
  local pattern=$'^stand ([1-9][0-9]*) [0-9]+\\.[0-9]{3} [0-9]+\\.[0-9]{3} /.*\n$'
  _st_read_registration "$1" && [[ $registration_bytes != *$'\0'* && $registration_bytes =~ $pattern ]]
}
_st_pid_absent() {
  node -e '
    const pid = Number(process.argv[1]);
    if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) process.exit(1);
    try { process.kill(pid, 0); process.exitCode = 1; }
    catch (error) { if (error.code !== "ESRCH") process.exitCode = 1; }
  ' "$1"
}

# Retired managed state requires manual verification.
_st_no_managed_records() {
  local retired=( "$SLOTS_DIR"/stand.managed.*.tmp(N) "$WHO".*.tmp(N) "$SLOTS_DIR"/stand.force.*(N) )
  [[ ! -e $SLOTS_DIR/stand.managed && ! -L $SLOTS_DIR/stand.managed &&
     ! -e $SLOTS_DIR/stand.effect && ! -L $SLOTS_DIR/stand.effect &&
     ! -e $SLOTS_DIR/stand.force && ! -L $SLOTS_DIR/stand.force && $#retired == 0 ]]
}

# With admission excluded and the ticket free, preserve ambiguous records for review.
_st_prior_registration() {
  local registration_bytes MATCH pid entry
  local -a match tickets
  _st_no_managed_records || return 73
  if [[ -e $WHO.tmp || -L $WHO.tmp ]]; then
    [[ ! -e $WHO && ! -L $WHO ]] && _st_read_staged_who "$WHO.tmp" || return 73
    pid=$match[1]
    # Identify tickets before checking PID absence, since a new arrival can queue without admission.
    for entry in "$SLOTS_DIR"/queue/<->(.N); do
      [[ $(<$entry) == "stand $pid "*' single /'* ]] && tickets+=( "$entry" )
    done
    _st_pid_absent "$pid" || return 73
    # Keep WHO.tmp as evidence until the dead writer's place in the queue is retired.
    for entry in "${tickets[@]}"; do
      _st_unlink_registration "$entry" || return 73
    done
    _st_unlink_registration "$WHO.tmp" || return 73
    return 1
  fi
  if [[ -e $WHO || -L $WHO ]]; then
    _st_read_registration "$WHO" && _st_who && _st_unlink_registration "$WHO" || return 73
    return 0
  fi
  return 1
}
