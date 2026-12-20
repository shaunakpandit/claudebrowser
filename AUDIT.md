# Claude Code sandbox and permissions audit (nixus, d4080)

d4080 imports `home/profiles/desktop.nix`, which brings in `home/shell/claudeCode.nix` (plan mode, allow list, sandbox) and `home/librewolf.nix`. Audited 2026-12-19 against LibreWolf 162.

## How lw reaches the browser

`lw` connects to `$XDG_RUNTIME_DIR/claudebrowser.sock`. The claudebrowser native host listens on that socket. LibreWolf starts the host when the claudebrowser extension connects, and stops it when the extension disconnects or the browser quits. The host relays each request to the extension, which runs it with the `tabs` API and content scripts.

The socket lives in a directory only your user can open (mode 0700). No TCP port is opened, and the browser doesn't report `navigator.webdriver`.

### Keeping it away from Proton Pass

| Layer | Enforced by | Stops |
|---|---|---|
| WebExtension isolation | Firefox | Reading Pass's storage, scripting its pages or the autofill dropdown frame it draws on login pages, and sending it trusted input |
| `http(s)` tabs only | the extension | Seeing, opening or screenshotting Pass's own pages (vault, settings), `about:` pages and local files |
| Login guard on every page command | the extension | Reading, clicking, typing or taking screenshots on pages with password, username, one-time-code or payment fields, including same-origin frames. So no Pass dropdown and no autofilled values. Data commands check again before returning |
| `eval` removed | the extension | Arbitrary page JavaScript, which could get around every guard above |
| `runtime_blocked_hosts` for `*.proton.me` and `*.protonmail.com` (`lib.policies`) | browser policy | Scripting or screenshotting Proton's web apps, where the Pass vault is one login away, even if the extension's code has a bug |

Two things remain:
- A login step that has only an email field with no `autocomplete` hint looks like any newsletter box, so the guard doesn't catch it. Claude could focus it, and Pass may show its dropdown, but synthetic input can't reach inside Pass's frame to pick an entry.
- `tabs` still lists the titles of Proton tabs. A Proton Mail title can show an unread count.

Automatic autofill in Pass stays as you have it, by your choice. Anything Pass fills lands on a login page, which lw refuses to read.

`nix flake check` runs `checks.<system>.e2e`. It starts a headless LibreWolf with the unsigned extension and the host in Nix's build sandbox, and with the same host-block policy pointed at `localhost`. It drives a test page through every lw command, then checks that each command is refused on login pages, a same-origin framed login, an email-first login, a password field revealed by a click, a password field that appears during `query`, non-web URLs, and the policy-blocked host. Last, it checks that the test password never appears in any lw output.

## What blocks lw today

| # | Blocker | Where | Effect |
|---|---|---|---|
| 1 | The extension isn't installed, and LibreWolf rejects unsigned extensions by default | `home/librewolf.nix` | Nothing listens on the socket. |
| 2 | The native host manifest isn't installed | `home/librewolf.nix` | The extension can't start the host. |
| 3 | The sandbox refuses Unix sockets with EPERM, both listening and connecting (tested) | `sandbox.enabled = true` | Run sandboxed, lw can't reach the host. |
| 4 | `allowUnsandboxedCommands = false` | `claudeCode.nix` | `excludedCommands` is the only way out. |
| 5 | lw isn't in `permissions.allow`, and `autoAllowBashIfSandboxed = false` | `claudeCode.nix` | Every call prompts. In plan mode, the default, nothing runs. |

## Suggested nixus changes (not applied)

`flake.nix`: add this repo as an input. Locking it is your step.

```nix
claudebrowser = {
  url = "git+file:///home/void/dev/claudebrowser"; # or its GitHub URL once pushed
  inputs.nixpkgs.follows = "nixpkgs";
};
```

`home/librewolf.nix`:

```nix
programs.librewolf = {
  nativeMessagingHosts = [ inputs.claudebrowser.packages.${pkgs.stdenv.hostPlatform.system}.host ];
  # Blocks the extension from Proton's sites; browser-enforced.
  policies = inputs.claudebrowser.lib.policies;
  profiles.void = {
    extensions.packages = [ inputs.claudebrowser.packages.${pkgs.stdenv.hostPlatform.system}.extension ];
    # The claudebrowser extension is unsigned.
    settings."xpinstall.signatures.required" = false;
  };
};
```

`extensions.force = true` is already set, and `extensions.autoDisableScopes = 0` is already in the profile settings.

`home/shell/claudeCode.nix`:

```nix
home.packages = [ inputs.claudebrowser.packages.${pkgs.stdenv.hostPlatform.system}.lw ];
programs.claude-code.settings = {
  permissions.allow = [ "Bash(lw:*)" ];
  sandbox.excludedCommands = [ "lw *" ];
};
```

Global CLAUDE.md, following the agent-browser line in `home/work/claude.nix`:

> `lw` drives the user's LibreWolf (see LIBREWOLF.md in ~/dev/claudebrowser). It runs outside the sandbox only when the command is exactly one bare call. Run it alone: no `cd … &&`, pipes, `;`, `&&`, redirects or env prefixes.

## Risks

- Any process running as your user can connect to the socket and drive the browser while the toolbar button is on. A process like that can already read your profile files, so the socket adds little. Other users can't connect.
- Turning off signature checks lets any unsigned extension in the profile load. On this profile, extensions come only from Nix (`extensions.force = true`).
- On pages that aren't login pages, an allowed lw can read whatever is shown and act on your behalf. It can't run arbitrary JavaScript, so it can't read `document.cookie` or `localStorage`. If you want approval per call, leave lw out of `allow`.
- The toolbar button turns the bridge off for the rest of the session. It turns back on when LibreWolf restarts.

## General sandbox findings

Sandbox reads use a deny list (`denyRead = secretDirectories`). Everything else in `$HOME` can be read by any sandboxed command and by the allowed `cat`, `head` and `tail`. From inside the sandbox I could list these:

- `~/.librewolf/void/`: `cookies.sqlite`, `logins.db`, `key4.db`
- `~/.config/librewolf`, `~/.mozilla`, `~/.config/net.imput.helium` (Helium cookies), `~/.config/epiphany`
- `~/.zsh_history`, `~/.config/anthropic`, `~/.config/vesktop` (Discord token), `~/.config/evolution`, `~/.config/goa-1.0`, `~/.config/kdeconnect`

I only listed directory names and did not read any of these files.

Suggested additions to `secretDirectories` in `claudeCode.nix`. lw doesn't read any of them, so none of this breaks it:

```nix
"~/.librewolf"
"~/.config/librewolf"
"~/.mozilla"
"~/.config/net.imput.helium"
"~/.config/epiphany"
"~/.config/anthropic"
"~/.config/vesktop"
"~/.config/evolution"
"~/.config/goa-1.0"
"~/.config/kdeconnect"
"~/.zsh_history"
```

The rest is as intended. Write access is limited to the project, nixus and temp. Network goes through the filtering proxy. The `nix` flag deny list carries its own `shortcut:` note. The git rewrite denies use prefix patterns, and their comment already names the gap (`git push -uf`).
