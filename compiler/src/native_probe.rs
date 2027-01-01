// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

//! Two small exported functions that let a host check and time the native layer.

use crate::native_layer::{shared_buffer, ERR_ARGUMENT};

/// The value [`three_live_kernel_native_probe`] returns for its arguments.
fn probe(a: i64, b: i32, c: f32) -> i64 {
    a ^ b as i64 ^ c.to_bits() as i64
}

/// Mixes its arguments into one number, so that a host can check at startup that it and this
/// library agree on how arguments are passed.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub extern "C" fn three_live_kernel_native_probe(a: i64, b: i32, c: f32) -> i64 {
    probe(a, b, c)
}

/// Doubles `len` numbers in place and returns `len`. Used to test and time shared buffers.
///
/// # Safety
/// `data` must be null or point to `len` writable, aligned doubles that nothing else is using.
#[cfg_attr(not(feature = "boa"), no_mangle)]
pub unsafe extern "C" fn three_live_kernel_native_double_all(data: *mut f64, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let Some(data) = (unsafe { shared_buffer(data, len) }) else { return ERR_ARGUMENT };
    for v in data.iter_mut() {
        *v *= 2.0;
    }
    data.len().min(i32::MAX as usize) as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exported_functions_check_their_arguments() {
        let mut data = [1.0, 2.5];
        unsafe {
            assert_eq!(three_live_kernel_native_double_all(data.as_mut_ptr(), 2), 2);
            assert_eq!(three_live_kernel_native_double_all(std::ptr::null_mut(), 2), ERR_ARGUMENT);
            let odd = data.as_mut_ptr().byte_add(4);
            assert_eq!(three_live_kernel_native_double_all(odd, 1), ERR_ARGUMENT);
        }
        assert_eq!(data, [2.0, 5.0]);
        assert_eq!(three_live_kernel_native_probe(1, 2, 0.0), 3);
    }
}
