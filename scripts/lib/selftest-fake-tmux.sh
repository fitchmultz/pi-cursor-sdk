#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
	new-session)
		case " $* " in
			*" remain-on-exit on "*) : >"$FAKE_TMUX_REMAIN_ON_EXIT" ;;
		esac
		;;
	kill-session) ;;
	capture-pane|display-message)
		# Like tmux: once pi exits, its session is gone unless new-session asked for remain-on-exit.
		pane_state="$(<"$FAKE_TMUX_PANE")"
		if [[ "$pane_state" == 1\|* && ! -e "$FAKE_TMUX_REMAIN_ON_EXIT" ]]; then
			echo "can't find session" >&2
			exit 1
		fi
		if [[ "$1" == "display-message" ]]; then
			cat "$FAKE_TMUX_PANE"
		# Like tmux: a dead pane's visible screen keeps only the exit notice; history keeps pi's output.
		elif [[ "$pane_state" == 1\|* && " $* " != *" -S "* ]]; then
			echo 'Pane is dead'
		else
			cat "$FAKE_TMUX_SCREEN"
		fi
		;;
	*)
		echo "unexpected tmux command: $*" >&2
		exit 64
		;;
esac
