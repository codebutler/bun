//! A part of ICU's C API (README.md). Derived from ICU4C 79.1 (LICENSE.md). macOS uses the system's.
#![cfg(not(any(target_vendor = "apple", bun_system_icu)))]
// The arguments come from JavaScript and a panic aborts the process.
#![deny(
    clippy::indexing_slicing,
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::unreachable
)]
#![warn(unused_must_use)]
#![feature(allocator_ext, fn_align)]

mod capi;
mod common;
mod i18n;
mod sys;
