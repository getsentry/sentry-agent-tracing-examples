// Pull the next operation only after the caller has processed the previous result.
// Breaking the loop leaves the remaining operations unstarted.
export const inOrder = async function* inOrder<T, R>(
  items: Iterable<T>,
  run: (item: T) => Promise<R>
) {
  for (const item of items) {
    yield run(item);
  }
};
