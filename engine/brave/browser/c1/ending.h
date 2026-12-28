#ifndef BRAVE_BROWSER_C1_ENDING_H_
#define BRAVE_BROWSER_C1_ENDING_H_

namespace content {
class RenderProcessHost;
}

namespace c1 {

// Writes a record when this page process ends in any way that was not planned, with what the system said about it. UI thread.
void WatchEnding(content::RenderProcessHost* host);

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_ENDING_H_
