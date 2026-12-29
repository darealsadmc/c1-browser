// The cookies in the headers of a request. Runs in the C1 page as well.

// "a=1; b=2" of a request -> [[name, value]]
export const cookiesSent = (headers = []) =>
  headers
    .filter(([name]) => name.toLowerCase() === 'cookie')
    .flatMap(([, line]) => line.split('; '))
    .filter(Boolean)
    .map((pair) => {
      const at = pair.indexOf('=');
      return at < 0 ? ['', pair] : [pair.slice(0, at), pair.slice(at + 1)];
    });
