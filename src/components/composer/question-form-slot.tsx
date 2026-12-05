import type { ComponentProps } from "react"
import type { QuestionPermission } from "@/components/composer/question-form"
import { questionFormCode } from "@/desk/pieces"

/**
 * An agent's questions over the composer (`QuestionPermission`), whose card loads once a Thread on screen asks: most
 * windows start with none, and none of it is in their first paint.
 */
export function QuestionFormSlot(props: ComponentProps<typeof QuestionPermission>) {
  const code = questionFormCode.use()
  if (!code) {
    void questionFormCode.read().catch(() => undefined)
    return null
  }
  return <code.QuestionPermission {...props} />
}
