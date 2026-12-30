// The tool that ends the reading of a long trace. While it is read, the thread that would answer computes, so the order
// is carried out in src/mcp-front.js. Here is what it does when nothing is being read.
export const readingVerbs = ({ flag }, traces) => ({
  stop_reading: {
    about:
      'End the reading of a long trace, after a tool said that its answer takes longer. What was read until then is answered when the same is asked again. With again, a trace that was read in part is read from its beginning next time.',
    args: [],
    props: { again: flag('Forget what was read in part') },
    run({ again }) {
      if (!again) return { note: 'Nothing is being read' };
      return { note: traces.forget() ? 'The next question reads the whole trace' : 'No trace was read in part' };
    },
  },
});
