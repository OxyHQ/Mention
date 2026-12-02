/**
 * The topics this deployment publishes.
 *
 * EMPTY ON PURPOSE. Production serves no topic until one is added here in a
 * reviewed change, and even then a topic is served only while its own `enabled`
 * and the `TOPIC_CONTEXT_ENABLED` switch are both true. A draft kept under
 * `docs/topic-context/` is not read by anything.
 *
 * To publish one, copy its JSON file next to this one, import it below and add
 * it to the list (docs/topic-context.md, "Turning a topic on").
 */

import { parseTopicConfigs } from '../topicSchema';

export const publishedTopics = parseTopicConfigs([]);
