#!/usr/bin/env bash
# Starts or stops the control-plane API for local development and verification.
# Keeps a pid file so stopping never relies on pattern-matching process names.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PIDFILE="${ROOT}/.qanxt-api.pid"
LOGFILE="${LOGFILE:-/tmp/qanxt-api.log}"

start() {
  if [[ -f "$PIDFILE" ]] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    echo "API already running (pid $(cat "$PIDFILE"))"; return 0
  fi
  set -a; [[ -f "${ROOT}/.env" ]] && . "${ROOT}/.env"; set +a
  # A verification that must prove the platform works without AI sets this, and it wins over
  # whatever .env says: AI off, and no hosted provider key the process could use.
  if [[ -n "${QANXT_FORCE_AI_DISABLED:-}" ]]; then
    export AI_DISABLED=true OPENAI_API_KEY= ANTHROPIC_API_KEY= GEMINI_API_KEY=
  fi
  export ASPNETCORE_ENVIRONMENT="${ASPNETCORE_ENVIRONMENT:-Development}"
  # The local database services-ctl.sh starts. Kept here, in a development script, and not in
  # appsettings.json, which ships with the product (TSC-044).
  export DATABASE_URL="${DATABASE_URL:-Host=localhost;Port=5432;Database=qanxt;Username=qanxt;Password=qanxt}"
  export ASPNETCORE_URLS="${API_URL:-http://localhost:5080}"
  export DOTNET_NOLOGO=1
  # Fault injection for the model provider, so the AI-failure golden suite can arm a
  # simulated timeout, malformed reply or schema violation and watch what the platform does.
  # This script starts a local development API only; it is off in every shipped
  # configuration, and the switch refuses to arm when it is off. Override by exporting
  # Ai__FaultInjection__Enabled=false before calling this.
  export Ai__FaultInjection__Enabled="${Ai__FaultInjection__Enabled:-true}"
  nohup dotnet run --project "${ROOT}/apps/api/src/QaNxt.Api" --no-launch-profile > "$LOGFILE" 2>&1 &
  echo $! > "$PIDFILE"
  echo "API starting (pid $(cat "$PIDFILE")), logs: $LOGFILE"
}

stop() {
  if [[ -f "$PIDFILE" ]]; then
    local pid; pid="$(cat "$PIDFILE")"
    # dotnet run spawns the app as a child; stop the whole group.
    pkill -TERM -P "$pid" 2>/dev/null || true
    kill -TERM "$pid" 2>/dev/null || true
    sleep 2
    pkill -KILL -P "$pid" 2>/dev/null || true
    kill -KILL "$pid" 2>/dev/null || true
    rm -f "$PIDFILE"
    echo "API stopped"
  else
    echo "No pid file; API not started by this script"
  fi
}

# Waits on the API, not on a stopwatch.
#
# This used to be sixty one-second iterations, and `dotnet run` builds before it serves: on a
# cold tree the build alone takes longer than that, so the wait expired mid-compile and
# printed the last twenty log lines — which were compiler warnings. `./scripts/verify-product`
# then stopped with "The API did not start", and a reader's first conclusion is that the
# product is broken rather than that a timer was shorter than a build. That is the same shape
# as every measurement fault on this project's record: an assumption of the harness, reported
# as the product's fault.
#
# So the ceiling is generous and it is not the signal. While the process is alive and its log
# is still growing, nothing has failed and there is nothing to report; a process that has
# exited is a failure now rather than in ten minutes; and the diagnosis says which of the
# three it was.
wait_ready() {
  local url="${API_URL:-http://localhost:5080}/health"
  local ceiling="${API_READY_TIMEOUT:-600}"
  local pid=""; [[ -f "$PIDFILE" ]] && pid="$(cat "$PIDFILE")"
  local size=0 last_size=-1 quiet=0 waited=0

  while (( waited < ceiling )); do
    if curl -fsS "$url" >/dev/null 2>&1; then
      echo "API ready after ${waited}s"; return 0
    fi

    # A process that is gone will not become ready. Stop now and say so, rather than spend the
    # rest of the ceiling waiting for something that cannot arrive.
    if [[ -n "$pid" ]] && ! kill -0 "$pid" 2>/dev/null; then
      echo "The API process (pid ${pid}) exited after ${waited}s without serving ${url}." >&2
      echo "Full log: ${LOGFILE}. Last lines:" >&2
      tail -20 "$LOGFILE" >&2
      return 1
    fi

    # Progress is the log growing: the build writing, then the host starting. Silence for a
    # long stretch while the process is still alive is the one case worth cutting short.
    size=$(wc -c < "$LOGFILE" 2>/dev/null || echo 0)
    if (( size == last_size )); then quiet=$(( quiet + 1 )); else quiet=0; fi
    last_size=$size

    if (( quiet >= 120 )); then
      echo "The API process (pid ${pid:-unknown}) is alive but has written nothing for 120s and has" >&2
      echo "not served ${url} in ${waited}s. Full log: ${LOGFILE}. Last lines:" >&2
      tail -20 "$LOGFILE" >&2
      return 1
    fi

    sleep 1
    waited=$(( waited + 1 ))
  done

  echo "The API did not serve ${url} within ${ceiling}s. The process is" >&2
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    echo "still alive and was still writing to its log, so it was most likely still building or" >&2
    echo "migrating. Raise API_READY_TIMEOUT if this machine is slow." >&2
  else
    echo "gone." >&2
  fi
  echo "Full log: ${LOGFILE}. Last lines:" >&2
  tail -20 "$LOGFILE" >&2
  return 1
}

case "${1:-start}" in
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  wait) wait_ready ;;
  *) echo "usage: $0 {start|stop|restart|wait}" >&2; exit 2 ;;
esac
