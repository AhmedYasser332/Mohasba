{
  description = "Mohasba Tracker v2 (جدول المحاسبة) — Tauri v2 Desktop App";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.05";
  };

  outputs =
    { self, nixpkgs }:
    let
      supportedSystems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems = nixpkgs.lib.genAttrs supportedSystems;
    in
    {
      packages = forAllSystems (
        system:
        let
          pkgs = import nixpkgs { inherit system; };
          mohasba-desktop = pkgs.callPackage ./nix/package.nix { };
        in
        {
          default = mohasba-desktop;
          inherit mohasba-desktop;
        }
      );

      apps = forAllSystems (system: {
        default = {
          type = "app";
          program = "${self.packages.${system}.default}/bin/mohasba-desktop";
        };
      });

      devShells = forAllSystems (
        system:
        let
          pkgs = import nixpkgs { inherit system; };
          libraries = with pkgs; [
            webkitgtk_4_1
            gtk3
            glib-networking
            libayatana-appindicator
            alsa-lib
            libsecret
            dbus
            openssl
            librsvg
          ];
        in
        {
          default = pkgs.mkShell {
            nativeBuildInputs = with pkgs; [
              pkg-config
              nodejs_22
              rustc
              cargo
              rustfmt
              clippy
            ];
            buildInputs = libraries;
            shellHook = ''
              export LD_LIBRARY_PATH="${pkgs.lib.makeLibraryPath libraries}:$LD_LIBRARY_PATH"
              export XDG_DATA_DIRS="${pkgs.gsettings-desktop-schemas}/share/gsettings-schemas/${pkgs.gsettings-desktop-schemas.name}:${pkgs.gtk3}/share/gsettings-schemas/${pkgs.gtk3.name}:$XDG_DATA_DIRS"
            '';
          };
        }
      );
    };
}
