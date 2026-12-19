// CLAUDE-OWNED — add (no id) / edit (?id=) a saved prompt inside the New Session sheet.
import { router, useLocalSearchParams } from 'expo-router';
import { PromptEditor } from '@/features/claude/prompts/PromptEditor';

export default function NewPromptEditorRoute() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  return <PromptEditor id={typeof id === 'string' && id ? id : undefined} variant="sheet" onDone={() => (router.canGoBack() ? router.back() : router.replace('/new/prompts'))} />;
}
