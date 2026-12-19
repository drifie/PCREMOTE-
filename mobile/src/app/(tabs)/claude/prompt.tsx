// CLAUDE-OWNED — add (no id) / edit (?id=) a saved prompt from the Claude tab.
import { router, useLocalSearchParams } from 'expo-router';
import { PromptEditor } from '@/features/claude/prompts/PromptEditor';

export default function PromptEditorRoute() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  return <PromptEditor id={typeof id === 'string' && id ? id : undefined} variant="tab" onDone={() => (router.canGoBack() ? router.back() : router.replace('/claude/prompts'))} />;
}
