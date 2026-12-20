# Claudebrowser

A simple repo with Claude skills and definitions that let agents drive the user's live local browser, LibreWolf, without opening a debugging port.

- [LIBREWOLF.md](LIBREWOLF.md): agent directives for working in the live browser: commands, an efficient read and act loop, rules, errors, and blockers.
- [extension/](extension): the claudebrowser WebExtension. It runs commands with the `tabs` API and content scripts. Its toolbar button turns the bridge on and off.
- [host.mjs](host.mjs): the native messaging host. LibreWolf starts it, and it relays requests from a Unix socket only your user can reach.
- [lw.mjs](lw.mjs): the `lw` CLI.
- [AUDIT.md](AUDIT.md): audit of the Claude Code sandbox and permissions in nixus, with the changes lw needs.

lw refuses login pages, non-web tabs and Proton's sites, so it can't reach the password manager. AUDIT.md lists each layer.

The flake exports `packages.<system>.{lw,host,extension}` and `lib.policies` for home-manager. AUDIT.md shows how to wire them in. `nix flake check` runs an end-to-end test against a headless LibreWolf.
