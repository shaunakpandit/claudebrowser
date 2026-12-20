# End-to-end: a headless LibreWolf with the extension and native host, driven through lw.
# Run by the flake check, which sets LW, MANIFEST, XPI and TEST_DIR and provides librewolf (with a policy that
# blocks the extension from localhost), python3 and file.
set -euo pipefail

export HOME=$PWD/home XDG_RUNTIME_DIR=$PWD/run MOZ_HEADLESS=1
mkdir -p "$HOME/.librewolf/native-messaging-hosts" "$XDG_RUNTIME_DIR" profile/extensions
ln -s "$MANIFEST" "$HOME/.librewolf/native-messaging-hosts/"
cp "$XPI" profile/extensions/
# LibreWolf only loads unsigned extensions with this off, as the user's profile must set too.
printf 'user_pref("%s", %s);\n' xpinstall.signatures.required false extensions.autoDisableScopes 0 > profile/user.js

python3 -m http.server 8000 --bind 127.0.0.1 --directory "$TEST_DIR" >/dev/null 2>&1 &
librewolf --no-remote --profile profile >librewolf.log 2>&1 &
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT

for _ in $(seq 120); do [[ -S $XDG_RUNTIME_DIR/claudebrowser.sock ]] && break; sleep 0.5; done
[[ -S $XDG_RUNTIME_DIR/claudebrowser.sock ]] || { cat librewolf.log; echo "the host never opened its socket"; exit 1; }

site=http://127.0.0.1:8000
transcript=$PWD/transcript

# Runs lw, keeping everything it prints so the secret check below sees all of it.
lw() { "$LW" "$@" 2>&1 | tee -a "$transcript"; return "${PIPESTATUS[0]}"; }

expect() {
  [[ $1 == *"$2"* ]] || { printf 'expected %q in:\n%s\n' "$2" "$1"; exit 1; }
  echo "ok: $2"
}

refuse() {
  local reason=$1
  shift
  local output
  if output=$(lw "$@"); then printf 'expected lw %s to fail, got:\n%s\n' "$*" "$output"; exit 1; fi
  expect "$output" "$reason"
}

# Driving an ordinary page.
tab=$(lw open "$site/page.html")
expect "$(lw tabs)" "$tab $site/page.html Test page"
[[ $(lw tabs) != *about:* ]] || { echo "tabs lists a non-web page"; exit 1; }
expect "$(lw snap "$tab")" '[0] input:text "Name"'
expect "$(lw snap page.html button)" '[1] button "Go"'
expect "$(lw snap "$tab")" '[3] input:checkbox "agree" = "on" (checked)'
lw type "$tab" 0 Ada
lw key "$tab" Enter
expect "$(lw text "$tab" '#out')" 'submitted:Ada'
lw type "$tab" 0 Grace
expect "$(lw snap "$tab" name)" '= "Grace"'
lw click "$tab" 1
expect "$(lw text "$tab" '#out')" 'clicked:Grace'
expect "$(lw query "$tab" li)" $'one\ntwo'
expect "$(lw query "$tab" a href)" "$site/next.html"
expect "$(lw query "$tab" '#name' value)" 'Grace'
expect "$(lw query "$tab" .late)" 'arrived late'
expect "$(lw query "$tab" '#nowhere')" 'no element matches #nowhere'
refuse 'no element [99]' click "$tab" 99
expect "$(lw text "$tab" '#missing')" 'no element matches #missing'
refuse '0 tabs match "nowhere"' snap nowhere
lw shot "$tab" shot.png
expect "$(file shot.png)" 'PNG image data'
expect "$(lw go "$tab" "$site/page.html?second")" 'page.html?second'

# eval is gone, and lw stays on the web.
if "$LW" eval "$tab" 1 >/dev/null 2>&1; then echo "eval still exists"; exit 1; fi
echo "ok: no eval"
refuse 'only opens http(s)' open file:///etc/passwd
refuse 'only opens http(s)' go "$tab" about:config

# A password field that appears after a click locks the page.
snap=$(lw snap "$tab" 'sign in')
lw click "$tab" "$(sed -n 's/^\[\([0-9]*\)\] button "Sign in".*/\1/p' <<<"$snap")"
refuse 'login page' snap "$tab"

# Login pages refuse every page command.
login=$(lw open "$site/login.html")
for command in "snap $login" "text $login" "query $login input value" "click $login 0" "type $login 0 x" "key $login Enter"; do
  # shellcheck disable=SC2086
  refuse 'login page' $command
done
refuse 'login page' shot "$login" login.png
[[ ! -e login.png ]] || { echo "a login page was screenshotted"; exit 1; }
refuse 'login page' snap "$(lw open "$site/email-first.html")"
refuse 'login page' text "$(lw open "$site/framed.html")"
# The field appears while query waits; the check after the wait catches it.
refuse 'login page' query "$(lw open "$site/delayed-login.html")" .late

# The browser policy blocks the extension from localhost, as lib.policies does for Proton.
blocked=$(lw open http://localhost:8000/page.html)
refuse 'policy blocks it' text "$blocked"
refuse 'policy blocks it' shot "$blocked" blocked.png

lw close second
[[ $(lw tabs) != *second* ]] || { echo "tab was not closed"; exit 1; }

if grep -q hunter2 "$transcript"; then echo "a password reached lw's output"; exit 1; fi
echo "ok: no password in any output"
echo "all passed"
