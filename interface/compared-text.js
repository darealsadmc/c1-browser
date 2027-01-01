// What the run of the program was held against, by `compared` of core/src/trial/on_recorded.rs.
const HELD_AGAINST = {
  returned: 'what the VM returned there',
  left: 'what the VM left there for the script, because it returned nothing',
};
export const comparedText = (compared) =>
  'The program of the first run, started with the values it had in the recording, against ' +
  `${HELD_AGAINST[compared] ?? 'what the VM returned or left there'}. It runs in the V8 test program, not in this page`;
