# ISO C23 v1.4.2 banned-call check (alloca, unbounded string APIs, unbounded scanf %s/%[).
function has_unbounded_scanf_s(fmt,    cleaned) {
	cleaned = fmt
	gsub(/%%/, "", cleaned)
	return cleaned ~ /%(hh|h|ll|l|j|z|t|L)?s/
}

function has_unbounded_scanf_scanset(fmt,    cleaned) {
	cleaned = fmt
	gsub(/%%/, "", cleaned)
	return cleaned ~ /%(hh|h|ll|l|j|z|t|L)?\[/
}

function check_scanf_format() {
	if (scan_fmt != "") {
		if (has_unbounded_scanf_s(scan_fmt)) {
			printf "%s:%d: unbounded %%s format in %s\n", FILENAME, scan_line, scan_call > "/dev/stderr"
			bad = 1
		} else if (has_unbounded_scanf_scanset(scan_fmt)) {
			printf "%s:%d: unbounded %%[ format in %s\n", FILENAME, scan_line, scan_call > "/dev/stderr"
			bad = 1
		}
	}
	scan_fmt = ""
}

FNR == 1 {
	block = 0
	continued = ""
	token = ""
	token_line = 0
	p_depth = 0
	pending_call = ""
	pending_line = 0
	scan_call = ""
	scan_line = 0
	scan_depth = 0
	scan_arg = 0
	scan_target_arg = 0
	scan_fmt = ""
}
{
	if (continued == "") line = FNR
	if (sub(/\\\r?$/, "", $0)) { continued = continued $0; next }
	rest = continued $0
	continued = ""
	while (length(rest)) {
		if (block) {
			end = index(rest, "*/")
			if (!end) break
			rest = substr(rest, end + 2)
			block = 0
		} else if (sub(/^\/\*/, "", rest)) {
			block = 1
		} else if (rest ~ /^\/\//) {
			break
		} else if (sub(/^[[:space:]]+/, "", rest)) {
			continue
		} else {
			match(rest, /^("(\\.|[^"\\])*"|\047(\\.|[^\047\\])*\047|[[:alnum:]_]+|.)/)
			tok = substr(rest, 1, RLENGTH)
			rest = substr(rest, RLENGTH + 1)

			callee = ""
			callee_line = 0
			if (tok == "(") {
				if (pending_call != "") {
					callee = pending_call
					callee_line = pending_line
				} else if (token ~ /^[[:alnum:]_]+$/) {
					callee = token
					callee_line = token_line
				}
			}

			if (callee ~ /^(alloca|__builtin_alloca|strcpy|strcat|sprintf|vsprintf|gets)$/) {
				printf "%s:%d: banned call to %s\n", FILENAME, callee_line, callee > "/dev/stderr"
				bad = 1
			}

			if (scan_depth > 0) {
				if (tok == "(") {
					scan_depth++
					if (scan_arg == scan_target_arg && scan_fmt != "") {
						scan_fmt = scan_fmt " "
					}
				} else if (tok == ")") {
					scan_depth--
					if (scan_depth == 0) {
						check_scanf_format()
						scan_call = ""
					} else if (scan_arg == scan_target_arg && scan_fmt != "") {
						scan_fmt = scan_fmt " "
					}
				} else if (tok == "," && scan_depth == 1) {
					if (scan_arg == scan_target_arg) {
						check_scanf_format()
					}
					scan_arg++
				} else if (scan_arg == scan_target_arg) {
					if (tok ~ /^"/) {
						scan_fmt = scan_fmt substr(tok, 2, length(tok) - 2)
					} else if (tok !~ /^(u8|u|U|L)$/ && scan_fmt != "") {
						scan_fmt = scan_fmt " "
					}
				}
			} else if (callee ~ /^(scanf|fscanf|sscanf|vscanf|vfscanf|vsscanf)$/) {
				scan_call = callee
				scan_line = callee_line
				scan_depth = 1
				scan_arg = 0
				scan_target_arg = (callee ~ /^(scanf|vscanf)$/) ? 0 : 1
				scan_fmt = ""
			}

			pending_call = ""
			pending_line = 0
			if (tok == "(") {
				if (p_depth > 0 && p_state[p_depth] != 0) {
					p_state[p_depth] = 2
				}
				p_depth++
				p_state[p_depth] = 0
				p_id[p_depth] = ""
				p_line[p_depth] = 0
			} else if (tok == "*" && p_depth > 0 && p_state[p_depth] == 0) {
				# Allow (*func)(...) inside parenthesized designators.
			} else if (tok ~ /^[[:alnum:]_]+$/ && p_depth > 0) {
				if (p_state[p_depth] == 0) {
					p_state[p_depth] = 1
					p_id[p_depth] = tok
					p_line[p_depth] = line
				} else {
					p_state[p_depth] = 2
				}
			} else if (tok == ")" && p_depth > 0) {
				if (p_state[p_depth] == 1) {
					closed_id = p_id[p_depth]
					closed_line = p_line[p_depth]
					p_depth--
					pending_call = closed_id
					pending_line = closed_line
					if (p_depth > 0) {
						if (p_state[p_depth] == 0) {
							p_state[p_depth] = 1
							p_id[p_depth] = closed_id
							p_line[p_depth] = closed_line
						} else {
							p_state[p_depth] = 2
						}
					}
				} else {
					p_depth--
					if (p_depth > 0) {
						p_state[p_depth] = 2
					}
				}
			} else if (p_depth > 0) {
				p_state[p_depth] = 2
			}

			token = tok
			token_line = line
		}
	}
}
END { exit (bad ? 1 : 0) }
