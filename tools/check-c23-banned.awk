# ISO C23 v1.4 banned-call check (alloca, unbounded string APIs, unbounded scanf %s).
function has_unbounded_scanf_s(fmt,    cleaned) {
	cleaned = fmt
	gsub(/%%/, "", cleaned)
	return cleaned ~ /%(hh|h|ll|l|j|z|t|L)?s/
}

function check_scanf_format() {
	if (scan_fmt != "" && has_unbounded_scanf_s(scan_fmt)) {
		printf "%s:%d: unbounded %%s format in %s\n", FILENAME, scan_line, scan_call > "/dev/stderr"
		bad = 1
	}
	scan_fmt = ""
}

FNR == 1 {
	block = 0
	continued = ""
	token = ""
	token_line = 0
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

			if (tok == "(" && token ~ /^(alloca|__builtin_alloca|strcpy|strcat|sprintf|vsprintf|gets)$/) {
				printf "%s:%d: banned call to %s\n", FILENAME, token_line, token > "/dev/stderr"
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
			} else if (tok == "(" && token ~ /^(scanf|fscanf|sscanf|vscanf|vfscanf|vsscanf)$/) {
				scan_call = token
				scan_line = token_line
				scan_depth = 1
				scan_arg = 0
				scan_target_arg = (token ~ /^(scanf|vscanf)$/) ? 0 : 1
				scan_fmt = ""
			}

			token = tok
			token_line = line
		}
	}
}
END { exit (bad ? 1 : 0) }
