import { useLayoutEffect, useRef, useState } from 'react';
import { Linking, Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@oxy.so/bloom/button';
import { RiDownload2Line } from '@oxy.so/bloom/icons/RiDownload2Line';
import { toast } from '@oxy.so/bloom/toast';
import { API_URL } from '@/config';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { authenticatedClient } from '@/utils/api';
import { withWatchAccount } from './watchHistory';

const fileRoot = `${API_URL.replace(/\/+$/, '')}/watch/downloads/file/`;

function isDownloadUrl(url: unknown): url is string {
  return (
    typeof url === 'string' &&
    url.startsWith(fileRoot) &&
    url.length === fileRoot.length + 64 &&
    /^[0-9a-f]{64}$/.test(url.slice(fileRoot.length))
  );
}

interface Props {
  viewerId: string;
  postId: string;
  mediaIndex: number;
}

/** The parent keys this action to a reader and the original attachment index. */
export function WatchDownload({ viewerId, postId, mediaIndex }: Props) {
  const { t } = useTranslation();
  const path = `/watch/downloads/${encodeURIComponent(postId)}/${mediaIndex}`;
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const eligibility = useQuery({
    queryKey: viewerQueryKeys.watchDownload(viewerId, postId, mediaIndex),
    queryFn: async ({ signal: lifetime }) => {
      const allowed = await withWatchAccount(
        viewerId,
        async (signal) => {
          const { data } = await authenticatedClient.get<{ allowed?: boolean }>(
            `${path}/eligibility`,
            {
              signal,
              retry: false,
            },
          );
          return data.allowed === true;
        },
        lifetime,
      );
      return allowed ?? false;
    },
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });

  useLayoutEffect(() => () => request.current?.abort(), []);

  // Only cache the eligibility check. A press gets a new short-lived ticket.
  async function download() {
    if (request.current || !eligibility.data) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    try {
      await withWatchAccount(
        viewerId,
        async (signal) => {
          const { data } = await authenticatedClient.get<{ url?: string }>(path, {
            signal,
            retry: false,
          });
          if (signal.aborted) return;
          if (!isDownloadUrl(data.url)) throw new Error('Invalid download address');
          // A new browser tab would lose its user gesture during the network round trip.
          if (Platform.OS === 'web') window.location.assign(data.url);
          else await Linking.openURL(data.url);
        },
        controller.signal,
      );
    } catch {
      if (!controller.signal.aborted) {
        toast(t('videos.downloadFailed'), { type: 'error' });
        void eligibility.refetch();
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  if (!eligibility.isSuccess || !eligibility.data) return null;
  return (
    <Button
      testID="watch-download"
      leadingIcon={RiDownload2Line}
      appearance="subtle"
      tone="neutral"
      size="sm"
      loading={pending}
      onPress={download}
    >
      {t('videos.download')}
    </Button>
  );
}
