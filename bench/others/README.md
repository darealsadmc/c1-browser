# VMs written by others

Everything in `bench/vm.js`, `bench/lookalikes.js` and `bench/hard-vm.js` was written by the same people as the lifter. These were not.

| Folder | Made with | Licence |
| --- | --- | --- |
| `js-virtualizer` | [js-virtualizer](https://github.com/aesthetic0001/js-virtualizer) 1.0.2, by aesthetic0001 | MIT, as stated in its package.json |
| `js-confuser-vm` | [js-confuser-vm](https://github.com/MichaelXF/js-confuser-vm) 0.1.5, by Michael Brasington | MIT |
| `js-vm-guard` | [@lxandr1/js-vm-guard](https://www.npmjs.com/package/@lxandr1/js-vm-guard) 1.0.16 | MIT |
| `krakvm` | [KrakVM](https://github.com/krakes-dev/KrakVm) at 17e11ad2, by Krakes | MIT |

Each `NAME.js` holds that project's VM and one function `f` turned into its bytecode; `NAME.json` has the original function and inputs.
The opcodes are shuffled by the tool. Two things were changed so that it runs without Node: the bytecode is unpacked already, and the
lines that load and export modules are gone.
`NAME.obfuscated.js` is the same file after the tool's second stage, which obfuscates the VM itself with
[js-confuser](https://github.com/MichaelXF/js-confuser) 2 (MIT), here with its preset `low`. `tools/obfuscate.js` makes such files.

`js-confuser-vm/NAME.STRENGTH.js` is a program of ours in that tool's VM, and `NAME.STRENGTH.json` has the program, the inputs, the seed, the
settings, and every instruction with its address and what the tool says it does. The tool writes the last part as comments at the top of the
script; they are taken out, so the script does not give itself away. `light` shuffles the opcodes, `middle` adds merged, specialised and doubled
opcodes and a table of handlers, `strong` adds everything else but the clock and the minifier: code that changes itself, a flattened control
flow, hidden constants and fake instructions. `minify` stays off because it needs a program of its own, so names such as `OP.ADD` are still there.
`tools/virtualize-samples.js` makes them again. The two other strong ones are left out, as they are large.

`js-vm-guard/NAME.plain.js` is its level 3 and `packed` its level 4, where the program is a mixed JSON text. It is a stack machine whose
instructions are lists such as `[18, 0]`. Its level 5 makes scripts that never end. `krakvm/NAME.plain.js` comes without the tool's second
stage, which obfuscates the VM itself: Windows Defender takes those for malware (`Trojan:JS/Obfuse.PAP!MTB`) and removes them. Two fifths
of its handlers are not in the script but in the program, as texts for `eval`. In both, our programs are written as a whole script, since
the tools know only a part of JavaScript. The JSON files are as above, with the instructions unpacked.

Not taken: [Ruam](https://github.com/owengregson/Ruam) (LGPL-2.1, and its result contains its own runtime, so samples would bring that
licence here) and [cy_jsvmp](https://github.com/2833844911/cy_jsvmp) (its LICENSE says Apache-2.0, its README says private).

## Ordinary code

`javascript-obfuscator/NAME.js` is a program of `bench/ordinary.js` after [javascript-obfuscator](https://github.com/javascript-obfuscator/javascript-obfuscator)
5.12.3 (BSD-2-Clause) with everything on that `ALL` in `tools/obfuscate.js` names. `js-confuser/sums.js` is one after js-confuser 2, preset `low`.
Neither tool is part of this repository, only what it made out of our own programs.
