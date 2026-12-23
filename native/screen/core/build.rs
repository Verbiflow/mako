//! On Windows, the AMF shim (src/platform/windows/amf.cpp) against AMD's public headers vendored in
//! native/video-windows/amf; AMF's runtime itself is loaded from AMD's driver when a stream starts.
fn main() {
    println!("cargo:rerun-if-changed=src/platform/windows/amf.cpp");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        cc::Build::new()
            .cpp(true)
            .file("src/platform/windows/amf.cpp")
            .include("../../video-windows/amf")
            .flag_if_supported("/std:c++17")
            .flag_if_supported("/EHsc")
            .compile("mako_amf");
        println!("cargo:rustc-link-lib=d3d11");
    }
}
