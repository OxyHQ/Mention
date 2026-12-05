import { preloadTopicPicker } from '@/components/interests/topicPickerLoader';
import { WelcomeScreen } from '@/components/welcome/WelcomeScreen.bloom';

// The first step draws the topic picker, which is its own chunk on the web:
// start it as this route loads, not when the step first renders.
void preloadTopicPicker().catch(() => undefined);

/** `/welcome` — the first-run flow `WelcomeRedirectGate` sends a new account to. */
export default function WelcomeRoute() {
  return <WelcomeScreen />;
}
