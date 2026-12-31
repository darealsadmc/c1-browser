//! Which places of a function every way to another place comes by.

/// Points with edges between them, and for each the last one that every way to it comes by. Point 0 is the beginning.
pub struct Flow {
    above: Vec<usize>,
    entered: Vec<usize>, // When a walk through the tree of `above` comes to it, and when it leaves
    left: Vec<usize>,
}
const NEVER: usize = usize::MAX;

impl Flow {
    pub fn new(to: &[Vec<usize>]) -> Self {
        let order = Self::order(to);
        let mut place = vec![NEVER; to.len()];
        order.iter().enumerate().for_each(|(n, point)| place[*point] = n);
        let mut from = vec![Vec::new(); to.len()];
        for point in &order {
            to[*point].iter().for_each(|next| from[*next].push(*point));
        }
        // Cooper, Harvey and Kennedy: from a first guess until nothing changes
        let mut above = vec![NEVER; to.len()];
        above[0] = 0;
        let mut goes_on = true;
        while goes_on {
            goes_on = false;
            for point in order.iter().skip(1) {
                let mut best = NEVER;
                for before in from[*point].iter().filter(|before| above[**before] != NEVER) {
                    best = if best == NEVER { *before } else { Self::common(&above, &place, best, *before) };
                }
                goes_on |= above[*point] != best;
                above[*point] = best;
            }
        }
        let (entered, left) = Self::times(&above);
        Self { above, entered, left }
    }
    /// All that can be reached, each behind one that leads to it if there is no way back
    fn order(to: &[Vec<usize>]) -> Vec<usize> {
        let mut seen = vec![false; to.len()];
        let mut out = Vec::new();
        let mut open = vec![(0, 0)];
        seen[0] = true;
        while let Some((point, n)) = open.last_mut() {
            match to[*point].get(*n) {
                Some(next) => {
                    *n += 1;
                    if !std::mem::replace(&mut seen[*next], true) {
                        open.push((*next, 0));
                    }
                }
                None => {
                    out.push(*point);
                    open.pop();
                }
            }
        }
        out.reverse();
        out
    }
    fn common(above: &[usize], place: &[usize], mut a: usize, mut b: usize) -> usize {
        while a != b {
            if place[a] > place[b] {
                a = above[a];
            } else {
                b = above[b];
            }
        }
        a
    }
    fn times(above: &[usize]) -> (Vec<usize>, Vec<usize>) {
        let mut below = vec![Vec::new(); above.len()];
        for (point, over) in above.iter().enumerate().skip(1).filter(|(_, over)| **over != NEVER) {
            below[*over].push(point);
        }
        let (mut entered, mut left) = (vec![0; above.len()], vec![0; above.len()]);
        let mut time = 0;
        let mut open = vec![(0, 0)];
        while let Some((point, n)) = open.last_mut() {
            if *n == 0 {
                entered[*point] = time;
            }
            time += 1;
            match below[*point].get(*n) {
                Some(next) => {
                    *n += 1;
                    open.push((*next, 0));
                }
                None => {
                    left[*point] = time;
                    open.pop();
                }
            }
        }
        (entered, left)
    }
    pub fn is_reached(&self, point: usize) -> bool {
        self.above[point] != NEVER
    }
    /// Whether every way to `to` comes by `by`
    pub fn always(&self, by: usize, to: usize) -> bool {
        self.entered[by] <= self.entered[to] && self.left[to] <= self.left[by]
    }
}

#[cfg(test)]
mod tests {
    use super::Flow;

    /// The same question, asked in the slow and simple way: can it still be reached when `by` is closed?
    fn slowly(to: &[Vec<usize>], by: usize, point: usize) -> bool {
        let mut seen = vec![false; to.len()];
        let mut open = if by == 0 { vec![] } else { vec![0] };
        while let Some(one) = open.pop() {
            if one != by && !std::mem::replace(&mut seen[one], true) {
                open.extend(&to[one]);
            }
        }
        !seen[point]
    }
    #[test]
    fn every_way_as_the_slow_answer_says() {
        let mut state = 7_u64;
        let mut random = |most: usize| {
            state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (state >> 33) as usize % most
        };
        for _ in 0..3000 {
            let size = 1 + random(9);
            let to: Vec<Vec<usize>> = (0..size).map(|_| (0..random(4)).map(|_| random(size)).collect()).collect();
            let flow = Flow::new(&to);
            let reached: Vec<usize> = (0..size).filter(|point| flow.is_reached(*point)).collect();
            for point in 0..size {
                let is_reached = point == 0 || !slowly(&to, size, point);
                assert_eq!(flow.is_reached(point), is_reached, "{to:?} {point}");
            }
            for (by, point) in reached.iter().flat_map(|by| reached.iter().map(move |point| (*by, *point))) {
                assert_eq!(flow.always(by, point), slowly(&to, by, point), "{to:?} {by} {point}");
            }
        }
    }
}
