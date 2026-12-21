{
  pkgs ? import <nixpkgs> { },
}:
let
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
pkgs.mkShell {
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
}
