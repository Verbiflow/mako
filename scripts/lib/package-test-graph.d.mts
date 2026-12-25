// What each package test's static import graph reaches that it mustn't.
export const OUT_OF_REACH: string[]
export interface PackageTestReach {
  test: string
  reaches: string[]
  computed: string[]
  files: number
}
export function packageTestReach(harnessNames: string[], avoid?: string[]): PackageTestReach[]
