// A profile that looks as if a C1 browser were open and recording, made of files alone.
import fs from 'node:fs';
import path from 'node:path';

const nameOf = (date) => date.toISOString().replace(/[-:Z]/g, '').replace(/[T.]/g, '-');

export class OpenBrowser {
  #dir;
  #number = 0;
  constructor(profile, { started = new Date(Date.now() - 5000), records = true } = {}) {
    this.#dir = path.join(profile, 'C1 session');
    this.lock = path.join(profile, 'lockfile');
    this.name = nameOf(started);
    fs.mkdirSync(this.#dir, { recursive: true });
    fs.writeFileSync(this.lock, '');
    fs.utimesSync(this.lock, started, new Date(started.getTime() - 100));
    if (records) this.nextPart();
  }
  part(number = this.#number) {
    return path.join(this.#dir, `c1-${this.name}-${String(number).padStart(5, '0')}.c1rec`);
  }
  nextPart() {
    fs.writeFileSync(this.part(++this.#number), '');
  }
  write(bytes) {
    fs.appendFileSync(this.part(), bytes);
  }
  // A crash leaves its parts; a normal end removes them.
  crash() {
    fs.rmSync(this.lock);
  }
}
