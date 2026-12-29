# VMs written by others

Everything in `bench/vm.js`, `bench/lookalikes.js` and `bench/hard-vm.js` was written by the same people as the lifter. These were not.

| Folder | Made with | Licence |
| --- | --- | --- |
| `js-virtualizer` | [js-virtualizer](https://github.com/aesthetic0001/js-virtualizer) 1.0.2, by aesthetic0001 | MIT, as stated in its package.json |

Each `NAME.js` holds that project's VM and one function `f` turned into its bytecode; `NAME.json` has the original function and inputs.
The opcodes are shuffled by the tool. Two things were changed so that it runs without Node: the bytecode is unpacked already, and the
lines that load and export modules are gone.
`NAME.obfuscated.js` is the same file after the tool's second stage, which obfuscates the VM itself with
[js-confuser](https://github.com/MichaelXF/js-confuser) 2 (MIT), here with its preset `low`. `tools/obfuscate.js` makes such files.

## Ordinary code

`javascript-obfuscator/NAME.js` is a program of `bench/ordinary.js` after [javascript-obfuscator](https://github.com/javascript-obfuscator/javascript-obfuscator)
5.12.3 (BSD-2-Clause) with everything on that `ALL` in `tools/obfuscate.js` names. `js-confuser/sums.js` is one after js-confuser 2, preset `low`.
Neither tool is part of this repository, only what it made out of our own programs.
