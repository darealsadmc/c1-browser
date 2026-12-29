// Puts what C1 knows about a WebAssembly module into Ghidra: comments, labels and bookmarks.
// Run it on the module that C1 wrote beside it, opened with the extension ghidra-wasm-plugin.
// It only adds: names, comments and code that are there already stay. It can run again.
//@category C1
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;

public class C1Marks extends GhidraScript {
	private static final String HEAD = "c1-marks 1";
	private static final String CATEGORY = "C1";

	@Override
	protected void run() throws Exception {
		String[] args = getScriptArgs();
		File beside = new File(getSourceFile().getParentFile().getAbsolutePath(), "marks.tsv");
		File file = args.length > 0 ? new File(args[0]) : beside;
		if (!file.isFile()) {
			file = askFile("The marks.tsv that C1 wrote", "Read");
		}
		List<String> lines = Files.readAllLines(file.toPath(), StandardCharsets.UTF_8);
		String[] head = lines.get(0).split("\t", -1);
		if (!head[0].equals(HEAD)) {
			throw new IllegalArgumentException("Not a marks.tsv of this version of C1: " + file);
		}
		// The places are those of one file. On another one every mark would be wrong.
		if (!head[1].equalsIgnoreCase(currentProgram.getExecutableSHA256())) {
			throw new IllegalArgumentException("These marks belong to another module, SHA-256 " + head[1]);
		}
		int set = 0;
		int lost = 0;
		for (String line : lines.subList(1, lines.size())) {
			if (line.isEmpty()) {
				continue;
			}
			monitor.checkCancelled();
			String[] parts = line.split("\t", -1);
			Address address = toAddr(Long.parseLong(parts[1], 16));
			if (!currentProgram.getMemory().contains(address)) {
				lost++;
				continue;
			}
			put(parts[0], address, plain(parts[2]));
			set++;
		}
		println("C1: " + set + " marks are set" + (lost > 0 ? ", " + lost + " have no memory here" : ""));
	}

	private void put(String kind, Address address, String text) throws Exception {
		switch (kind) {
			case "function":
				setPlateComment(address, joined(getPlateComment(address), text));
				break;
			case "comment":
				setPreComment(address, joined(getPreComment(address), text));
				break;
			case "bookmark":
				createBookmark(address, CATEGORY, text);
				break;
			case "label":
				if (getSymbolAt(address, text, currentProgram.getGlobalNamespace()) == null) {
					createLabel(address, text, false);
				}
				break;
			default:
				throw new IllegalArgumentException("An unknown kind of mark: " + kind);
		}
	}

	private static String joined(String old, String text) {
		if (old == null || old.isEmpty()) {
			return text;
		}
		return old.contains(text) ? old : old + "\n" + text;
	}

	// \t, \n and \\ stand for what would end a field or a line.
	private static String plain(String text) {
		StringBuilder out = new StringBuilder();
		for (int n = 0; n < text.length(); n++) {
			char c = text.charAt(n);
			if (c != '\\' || n + 1 == text.length()) {
				out.append(c);
				continue;
			}
			char next = text.charAt(++n);
			out.append(next == 'n' ? '\n' : next == 't' ? '\t' : next);
		}
		return out.toString();
	}
}
