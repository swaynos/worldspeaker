const MAX_DIGITS = 256;

function gcd(left, right) {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) {
    [a, b] = [b, a % b];
  }
  return a === 0n ? 1n : a;
}

export class RationalError extends TypeError {
  constructor(message) {
    super(message);
    this.name = "RationalError";
  }
}

export function rational(numerator, denominator = 1n) {
  let n = BigInt(numerator);
  let d = BigInt(denominator);
  if (d === 0n) throw new RationalError("Rational denominator must not be zero");
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const divisor = gcd(n, d);
  return { n: n / divisor, d: d / divisor };
}

export function parseRational(
  value,
  { label = "value", positive = false, nonNegative = false, allowNegative = false } = {},
) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_DIGITS * 2 + 1) {
    throw new RationalError(`${label} must be an exact rational string`);
  }
  const negative = value.startsWith("-");
  if (negative && !allowNegative) {
    throw new RationalError(`${label} must not be negative`);
  }
  const unsigned = negative ? value.slice(1) : value;

  let result;
  if (/^\d+$/.test(unsigned)) {
    result = rational(BigInt(unsigned));
  } else if (/^\d+\/\d+$/.test(unsigned)) {
    const [numerator, denominator] = unsigned.split("/");
    if (numerator.length > MAX_DIGITS || denominator.length > MAX_DIGITS) {
      throw new RationalError(`${label} exceeds the supported rational size`);
    }
    if (BigInt(denominator) === 0n) throw new RationalError(`${label} denominator must be positive`);
    result = rational(BigInt(numerator), BigInt(denominator));
  } else if (/^\d+\.\d+$/.test(unsigned)) {
    const [whole, fraction] = unsigned.split(".");
    if (whole.length + fraction.length > MAX_DIGITS) {
      throw new RationalError(`${label} exceeds the supported rational size`);
    }
    result = rational(BigInt(`${whole}${fraction}`), 10n ** BigInt(fraction.length));
  } else {
    throw new RationalError(`${label} must be an integer, decimal, or numerator/denominator string`);
  }
  if (negative) result = rational(-result.n, result.d);

  if (positive && result.n <= 0n) throw new RationalError(`${label} must be positive`);
  if (nonNegative && result.n < 0n) throw new RationalError(`${label} must not be negative`);
  return result;
}

export function formatRational(value) {
  const normalized = rational(value.n, value.d);
  return normalized.d === 1n ? normalized.n.toString() : `${normalized.n}/${normalized.d}`;
}

export function add(left, right) {
  return rational(left.n * right.d + right.n * left.d, left.d * right.d);
}

export function subtract(left, right) {
  return rational(left.n * right.d - right.n * left.d, left.d * right.d);
}

export function multiply(left, right) {
  return rational(left.n * right.n, left.d * right.d);
}

export function divide(left, right) {
  if (right.n === 0n) throw new RationalError("Cannot divide by zero");
  return rational(left.n * right.d, left.d * right.n);
}

export function compare(left, right) {
  const difference = left.n * right.d - right.n * left.d;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

export function equals(left, right) {
  return compare(left, right) === 0;
}

export function negate(value) {
  return rational(-value.n, value.d);
}

export function absolute(value) {
  return value.n < 0n ? negate(value) : value;
}

export function minimum(left, right) {
  return compare(left, right) <= 0 ? left : right;
}

export function maximum(left, right) {
  return compare(left, right) >= 0 ? left : right;
}

export function clamp(value, lower, upper) {
  return minimum(maximum(value, lower), upper);
}

export function isZero(value) {
  return value.n === 0n;
}

export const ZERO = rational(0n);
export const ONE = rational(1n);
