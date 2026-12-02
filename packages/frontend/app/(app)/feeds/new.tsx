import { SupervisedFeatureGate } from '@/components/SupervisedFeatureGate.bloom';
import FeedBuilder from '@/components/feeds/LazyFeedBuilder';
import { toElement, Embed } from '@oxy.so/bloom-language/core';

function NewFeedScreen() {
  return <FeedBuilder />;
}

export default function AvailableNewFeedScreen() {
  return toElement(SupervisedFeatureGate({ children: Embed(<NewFeedScreen />) }));
}
