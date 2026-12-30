# ISO C23 v1.4 banned-call check (alloca, unbounded string APIs, unbounded scanf %s).
FNR == 1 { block = 0; continued = ""; token = ""; prev_call = "" }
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
			if (rest ~ /^\(/ && token ~ /^(alloca|__builtin_alloca|strcpy|strcat|sprintf|vsprintf|gets)$/) {
				printf "%s:%d: banned call to %s\n", FILENAME, token_line, token > "/dev/stderr"
				bad = 1
			}
			if (token ~ /^(scanf|fscanf|sscanf|vscanf|vfscanf|vsscanf)$/ && rest ~ /^\([^;\n]*%(\*?[0-9]*[^0-9\n]*)?s/) {
				if (rest ~ /^\([^;\n]*"[^"]*%s/) {
					printf "%s:%d: unbounded %%s format in %s\n", FILENAME, token_line, token > "/dev/stderr"
					bad = 1
				}
			}
			match(rest, /^("(\\.|[^"\\])*"|\047(\\.|[^\047\\])*\047|[[:alnum:]_]+|.)/)
			token = substr(rest, 1, RLENGTH)
			token_line = line
			rest = substr(rest, RLENGTH + 1)
		}
	}
}
END { exit bad }
