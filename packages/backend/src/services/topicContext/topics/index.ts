/**
 * The topics this deployment publishes.
 *
 * A topic is served only while its own `enabled` and the `TOPIC_CONTEXT_ENABLED`
 * switch are both true; adding one here changes nothing for readers until the
 * switch is on. To publish another, put its JSON file next to this one, import it
 * below and add it to the list (docs/topic-context.md, "Turning a topic on").
 */

import { parseTopicConfigs } from '../topicSchema';
import palestine from './palestine.json';

export const publishedTopics = parseTopicConfigs([palestine]);
