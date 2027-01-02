// Stands in for the agent inside, where only the window of a long conversation is tried.
const say = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
const text = Array.from({ length: 300 }, (_, n) => `line ${n} of what it found`).join('\n');
process.stdin.once('data', () => {
  say({ is: 'began', act: false });
  say({ is: 'models', models: [{ name: 'made-up', is_used: true }], providers: [] });
  say({ is: 'asked', text: 'What does it do?' });
  say({ is: 'said', pieces: [{ text: `\`\`\`\n${text}\n\`\`\`` }] });
  say({ is: 'done', steps: 1, read: 10, cached: 0, written: 10, cost: 0, ms: 5 });
});
