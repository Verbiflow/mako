import {
  ElicitationPropertySchema as ElicitationProperty,
  MultiSelectItems as MultiSelect,
  type ElicitationContentValue,
  type ElicitationPropertySchema,
} from "@agentclientprotocol/sdk"
import type { LiveInputQuestion } from "../contracts/providers-acp.js"

function elicitationOptions(
  values: string[] | null | undefined,
  titled:
    | Array<{ const: string; title: string; description?: string | null }>
    | null
    | undefined
): LiveInputQuestion["options"] {
  if (titled) {
    const labels = titled.map(option => option.title.trim() || option.const)
    const counts = new Map<string, number>()
    for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1)
    return titled.map((option) => ({
      // Native forms can give different values the same human title. Keep the
      // title, but expose the value so the user can distinguish those choices.
      label: (counts.get(option.title.trim() || option.const) ?? 0) > 1
        ? `${option.title.trim() || option.const} (${option.const})`
        : option.title.trim() || option.const,
      description: option.description ?? "",
      value: option.const,
    }))
  }
  return (values ?? []).map((value) => ({
    label: value,
    description: "",
    value,
  }))
}

export function elicitationQuestion(
  id: string,
  property: ElicitationPropertySchema,
  required: boolean
): LiveInputQuestion | null {
  if (ElicitationProperty.isString(property)) {
    return {
      id,
      header: property.title ?? id,
      question: property.description ?? property.title ?? id,
      isSecret: false,
      allowOther: !property.enum && !property.oneOf,
      required,
      valueType: "string",
      options: elicitationOptions(property.enum, property.oneOf),
      defaultValues: property.default ? [property.default] : undefined,
    }
  }
  if (
    ElicitationProperty.isNumber(property) ||
    ElicitationProperty.isInteger(property)
  ) {
    return {
      id,
      header: property.title ?? id,
      question: property.description ?? property.title ?? id,
      isSecret: false,
      allowOther: true,
      required,
      valueType: property.type,
      options: [],
      defaultValues:
        property.default === null || property.default === undefined
          ? undefined
          : [String(property.default)],
    }
  }
  if (ElicitationProperty.isBoolean(property)) {
    return {
      id,
      header: property.title ?? id,
      question: property.description ?? property.title ?? id,
      isSecret: false,
      allowOther: false,
      required,
      valueType: "boolean",
      options: [
        { label: "Yes", description: "", value: "true" },
        { label: "No", description: "", value: "false" },
      ],
      defaultValues:
        property.default === null || property.default === undefined
          ? undefined
          : [String(property.default)],
    }
  }
  if (ElicitationProperty.isArray(property)) {
    const options = MultiSelect.isTitled(property.items)
      ? elicitationOptions(undefined, property.items.anyOf)
      : MultiSelect.isString(property.items)
        ? elicitationOptions(property.items.enum, undefined)
        : []
    if (options.length === 0) return null
    return {
      id,
      header: property.title ?? id,
      question: property.description ?? property.title ?? id,
      isSecret: false,
      allowOther: false,
      required,
      valueType: "string-array",
      options,
      defaultValues: property.default ?? undefined,
    }
  }
  return null
}

/** A question id that numbers it (`q10`): its words before the number, and the number. */
const NUMBERED = /^(\D*)(\d+)$/

/**
 * Questions in the order their ids number them, where every id is the same words and a number: a form sent as an object
 * whose keys were sorted as text (agy 1.5.22's `ask_question`, ten or more: q1, q10, q2) is asked q1, q2, … q10.
 */
function numbered(questions: LiveInputQuestion[]): LiveInputQuestion[] {
  const ids = questions.map((question) => NUMBERED.exec(question.id))
  const prefix = ids[0]?.[1]
  if (!ids.every((id) => id && id[1] === prefix)) return questions
  return questions.map((question, index) => ({ question, n: Number(ids[index]![2]) })).sort((a, b) => a.n - b.n).map(({ question }) => question)
}

/**
 * A form's questions. A choice, or a pick of several, followed by an optional free-form field for it (`<id>_other`, a
 * plain string: agy 1.5.22's `ask_question` sends `q1` with its choices and `q1_other` "Optional free-form answer to:
 * …") is one question that takes Other, whose words go back in that field (`others`). Null when a property can't be
 * asked.
 */
export function elicitationForm(
  properties: Record<string, ElicitationPropertySchema>,
  required: ReadonlySet<string>
): { questions: LiveInputQuestion[]; others: Map<string, string> } | null {
  const questions: LiveInputQuestion[] = []
  const others = new Map<string, string>()
  for (const [id, property] of Object.entries(properties)) {
    const base = id.endsWith("_other") ? id.slice(0, -"_other".length) : undefined
    const chosen = base === undefined ? undefined : questions.find((question) => question.id === base)
    if (chosen && (chosen.valueType === "string" || chosen.valueType === "string-array") && chosen.options.length && !chosen.required &&
      !required.has(id) && ElicitationProperty.isString(property) && !property.enum && !property.oneOf) {
      chosen.allowOther = true
      others.set(chosen.id, id)
      continue
    }
    const question = elicitationQuestion(id, property, required.has(id))
    if (!question) return null
    questions.push(question)
  }
  return { questions: numbered(questions), others }
}

export function elicitationContent(
  questions: LiveInputQuestion[],
  answers: Record<string, string[]>,
  others: ReadonlyMap<string, string> = new Map()
): Record<string, ElicitationContentValue> | null {
  const content: Record<string, ElicitationContentValue> = {}
  for (const question of questions) {
    const values = answers[question.id] ?? []
    if (values.length === 0) {
      if (question.required) return null
      continue
    }
    const other = others.get(question.id)
    const offered = new Set(question.options.map((option) => option.value ?? option.label))
    // A pick of several keeps the choices it picked and sends the person's own words beside them, in the free-form field.
    if (other && question.valueType === "string-array") {
      const picked = values.filter((value) => offered.has(value))
      const own = values.filter((value) => !offered.has(value) && value.trim())
      if (picked.length) content[question.id] = picked
      if (own.length) content[other] = own.join("\n")
      continue
    }
    if (other && !offered.has(values[0] ?? "")) {
      content[other] = values[0] ?? ""
      continue
    }
    if (question.valueType === "number" || question.valueType === "integer") {
      const value = Number(values[0])
      if (!Number.isFinite(value)) return null
      if (question.valueType === "integer" && !Number.isInteger(value))
        return null
      content[question.id] = value
    } else if (question.valueType === "boolean") {
      content[question.id] = values[0] === "true"
    } else if (question.valueType === "string-array") {
      content[question.id] = values
    } else {
      content[question.id] = values[0] ?? ""
    }
  }
  return content
}
