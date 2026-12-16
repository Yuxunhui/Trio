use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=native/App.m");
    println!("cargo:rerun-if-changed=native/Shortcuts.h");
    println!("cargo:rerun-if-changed=native/Clipboard.h");
    println!("cargo:rerun-if-changed=native/Paste.h");
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap() != "macos" {
        return;
    }
    let obj = PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("App.o");
    let compiled = Command::new("xcrun")
        .args([
            "clang",
            "-fobjc-arc",
            "-fblocks",
            "-mmacosx-version-min=13.0",
            "-O2",
            "-Wall",
            "-Wextra",
            "-Wno-unused-parameter",
            "-c",
            "native/App.m",
            "-o",
        ])
        .arg(&obj)
        .status()
        .unwrap();
    assert!(compiled.success(), "AppKit build failed");
    println!("cargo:rustc-link-arg={}", obj.display());
    // Rust links with -nodefaultlibs. Clang emits a call into compiler-rt for
    // @available on macOS versions newer than the deployment target.
    let dir = Command::new("xcrun")
        .args(["clang", "--print-resource-dir"])
        .output()
        .unwrap();
    assert!(dir.status.success());
    let runtime = PathBuf::from(String::from_utf8(dir.stdout).unwrap().trim())
        .join("lib/darwin/libclang_rt.osx.a");
    println!("cargo:rustc-link-arg={}", runtime.display());
    for framework in [
        "AppKit",
        "Foundation",
        "WebKit",
        "Carbon",
        "ApplicationServices",
        "ImageIO",
        "CoreGraphics",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
    println!("cargo:rustc-link-lib=objc");
}
