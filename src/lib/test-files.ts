/**
 * Which changed files are tests, by path alone: what Changes folds out of its list when the person keeps test files
 * folded (Changes › the view menu › Test files). One rule for the Files list and the Review stream, so both fold the
 * same files and count them the same way.
 *
 * A file is a test when its name says so in the convention of its language (`retry.test.ts`, `retry_spec.rb`,
 * `retry_test.go`, `test_retry.py`, `RetryTests.swift`, `test-retry.ts`, a `.snap`), or when it sits in a folder
 * kept for tests (`__tests__/`, `tests/`, `spec/`, `e2e/`, `fixtures/`, …). A folder that only begins with the word
 * (`testing/`, `contest/`) isn't one.
 */

const TEST_FOLDER = /(^|\/)(__tests__|__mocks__|__snapshots__|__fixtures__|tests?|specs?|e2e|testdata|test-data|fixtures?)\//i

const TEST_NAMES: readonly RegExp[] = [
  // retry.test.ts, retry.spec.jsx, checkout.e2e.ts, and the same in any language that names them so.
  /\.(test|spec|e2e)\.[a-z0-9]+$/i,
  // Go, Python, Ruby, Elixir, Rust: retry_test.go, retry_test.py, retry_spec.rb, retry_test.exs, retry_tests.rs.
  /_(test|tests|spec)\.(go|py|rb|exs|rs)$/i,
  // Python's other way, and a script named for its check: test_retry.py, test-retry.ts.
  /^test_[^/]+\.py$/i,
  /^test-[^/]+\.[cm]?[jt]sx?$/i,
  // Swift, Kotlin, Java, C#, Scala, Objective-C: RetryTests.swift, RetryTest.kt, RetrySpec.scala.
  /[a-z0-9](Tests?|Spec)\.(swift|kt|kts|java|cs|scala|m|mm)$/,
  // Snapshots a test wrote.
  /\.snap$/i,
]

/** True when `path` (relative to its repository, `/`-separated) is a test file. */
export function isTestFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1)
  return TEST_FOLDER.test(path) || TEST_NAMES.some((pattern) => pattern.test(name))
}

/** The files a list shows, and how many test files were folded out of it. */
export interface FoldedFiles<File> {
  shown: readonly File[]
  folded: number
}

/** The files to list, and how many test files were folded out of them; with `fold` off, every file. */
export function foldTestFiles<File extends { path: string }>(files: readonly File[], fold: boolean): FoldedFiles<File> {
  if (!fold) return { shown: files, folded: 0 }
  const shown = files.filter((file) => !isTestFile(file.path))
  return { shown: shown.length === files.length ? files : shown, folded: files.length - shown.length }
}

/** The quiet line where folded files would be: "4 test files folded". */
export function foldedTestWords(folded: number): string {
  return `${folded} test ${folded === 1 ? "file" : "files"} folded`
}
