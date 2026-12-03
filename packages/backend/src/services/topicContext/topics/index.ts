/**
 * The topics this deployment publishes.
 *
 * A topic is served only while its own `enabled` is true, so listing one here
 * with `"enabled": false` changes nothing for readers. To publish another, put its JSON file next to this one, import it
 * below and add it to the list (docs/topic-context.md, "Turning a topic on").
 */

import { parseTopicConfigs } from '../topicSchema';
import palestine from './palestine.json';

export const publishedTopics = parseTopicConfigs([palestine]);
