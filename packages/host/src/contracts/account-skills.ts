/**
 * The person's skills as they follow the account (`GET/PUT /v1/accounts/:id/skills`): each skill by name, with its
 * files named by their SHA-256, which the account keeps once (`…/skill-files/:sha256`). Never a skill that holds a
 * secret: a device screens each before anything leaves it (`tools/skill-account.ts`).
 */
export type AccountSkillFile = { path: string; sha256: string; bytes: number }
export type AccountSkill = { name: string; description: string; hash: string; files: AccountSkillFile[] }
export type AccountSkillList = { skills: AccountSkill[]; revision: number }
