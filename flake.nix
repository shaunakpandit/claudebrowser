{
  description = "Let Claude drive your running LibreWolf: a WebExtension, its native messaging host, and the lw CLI";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;
      addonId = "claudebrowser@local";
      forSystems = systems: f: lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      # Enforced by the browser, so the extension can't script or screenshot these hosts whatever its code does.
      policiesBlocking = hosts: { ExtensionSettings.${addonId}.runtime_blocked_hosts = hosts; };
    in
    {
      # For programs.librewolf.policies: keeps the extension off Proton's web apps, where the Pass vault is one login away.
      lib.policies = policiesBlocking [
        "*://*.proton.me"
        "*://*.protonmail.com"
      ];

      packages = forSystems lib.systems.flakeExposed (pkgs: {
        default = self.packages.${pkgs.stdenv.hostPlatform.system}.lw;

        lw = pkgs.writeShellScriptBin "lw" ''exec ${lib.getExe pkgs.nodejs} ${./lw.mjs} "$@"'';

        # For programs.librewolf.nativeMessagingHosts.
        host = pkgs.writeTextDir "lib/mozilla/native-messaging-hosts/claudebrowser.json" (
          builtins.toJSON {
            name = "claudebrowser";
            description = "Relays lw commands to the claudebrowser extension";
            path = "${pkgs.writeShellScript "claudebrowser-host" ''exec ${lib.getExe pkgs.nodejs} ${./host.mjs} "$@"''}";
            type = "stdio";
            allowed_extensions = [ addonId ];
          }
        );

        # For programs.librewolf.profiles.<name>.extensions.packages. Unsigned, so the profile needs
        # xpinstall.signatures.required = false.
        extension =
          pkgs.runCommand "claudebrowser-extension"
            {
              nativeBuildInputs = [ pkgs.zip ];
              passthru = { inherit addonId; };
            }
            ''
              directory="$out/share/mozilla/extensions/{ec8030f7-c20a-464f-9b0e-13a3a9e97384}"
              mkdir -p "$directory"
              cd ${./extension}
              zip -qr "$directory/${addonId}.xpi" .
            '';
      });

      checks = forSystems [ "x86_64-linux" "aarch64-linux" ] (
        pkgs:
        let
          packages = self.packages.${pkgs.stdenv.hostPlatform.system};
        in
        {
          e2e =
            pkgs.runCommand "claudebrowser-e2e"
              {
                nativeBuildInputs = [
                  # The same policy mechanism as lib.policies, pointed at a host the test can serve.
                  (pkgs.librewolf.override { extraPolicies = policiesBlocking [ "*://localhost" ]; })
                  pkgs.python3
                  pkgs.file
                ];
                LW = lib.getExe packages.lw;
                MANIFEST = "${packages.host}/lib/mozilla/native-messaging-hosts/claudebrowser.json";
                XPI = "${packages.extension}/share/mozilla/extensions/{ec8030f7-c20a-464f-9b0e-13a3a9e97384}/${addonId}.xpi";
                TEST_DIR = ./test;
              }
              ''
                bash ${./test/e2e.sh}
                # Kept so a reviewer can see what a background-tab screenshot looks like.
                install -D shot.png $out/shot.png
              '';
        }
      );
    };
}
