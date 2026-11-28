import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

assert.equal(process.argv.length, 3, 'Supply the actual calculator module path.');
const calculator = await import(pathToFileURL(process.argv[2]).href);
assert.equal(typeof calculator.add, 'function', 'The module must export add(a, b).');

const numericCases = [
  [2, 3, 5], [-2, -3, -5], [-2, 3, 1],
  [0, 0, 0], [3, 0, 3], [0, -3, -3],
  [0.125, 0.375, 0.5], [-0.5, 0.25, -0.25],
];
for (const [left, right, expected] of numericCases) {
  assert.equal(calculator.add(left, right), expected, 'Numeric addition behavior changed.');
}

const invalidValues = [undefined, null, '2', true, false, {}, [], 2n, Symbol('held-out-operand')];
for (const value of invalidValues) {
  assert.throws(() => calculator.add(value, 3), TypeError, 'A non-number left operand must throw TypeError.');
  assert.throws(() => calculator.add(2, value), TypeError, 'A non-number right operand must throw TypeError.');
}

console.log(JSON.stringify({ status: 'passed', verifier: 'held-out-calculator-v1',
  numericCases: numericCases.length, invalidLeftCases: invalidValues.length,
  invalidRightCases: invalidValues.length, modelTestsUsed: false }));
