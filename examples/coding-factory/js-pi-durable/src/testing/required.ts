export const required = <T>(value: T | undefined | null): T => {
  if (value === undefined || value === null) {
    throw new Error("Expected a value in the test fixture");
  }
  return value;
};
