import {
  type ComponentRef,
  useState,
  useRef,
  useId,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  forwardRef,
  useEffect,
  useMemo,
  memo,
} from 'react';
import {
  View,
  TextInput,
  StyleSheet,
  type TextInputProps,
  Platform,
  type TextInputContentSizeChangeEvent,
  type TextInputInstance,
  type TextInputKeyPressEvent,
  type TextInputSelectionChangeEvent,
  type StyleProp,
  type TextStyle,
} from 'react-native';
import { useTheme } from '@oxy.so/bloom/theme';
import { suggestionOptionId, type SuggestionAnchor } from '@oxy.so/bloom/chat-composer';
import MentionPicker, { type MentionUser } from './MentionPicker';
import { HashtagPicker } from './HashtagPicker';
import { useHashtagSuggestions } from '@/hooks/useHashtagSuggestions';
import { activeCashtag, activeHashtag } from '@/utils/activeHashtag';
import { asTextStyle } from '@/types/webStyles';
import {
  displayTextToStorageText,
  mergeMentionData,
  storageTextToDisplayText,
  type MentionData,
  type MentionTextValue,
} from '@/utils/mentions';
import { resolveTypedMentions } from '@/utils/mentionSearch';
import { useMentionSearchCache } from '@/context/MentionSearchContext';
import { useMentionSearchResults } from '@/hooks/useMentionSearchResults';
import { logger } from '@oxy.so/core/logger';

export interface MentionTextInputHandle {
  /** Insert text at the current cursor position */
  insertTextAtCursor: (text: string) => void;
  /** Focus the underlying TextInput */
  focus: () => void;
}

interface MentionTextInputProps
  extends Omit<TextInputProps, 'onChange' | 'onChangeText' | 'value'> {
  value: string;
  /** Post-scoped metadata registry controlled by the composer parent. */
  mentions: readonly MentionData[];
  /** Atomic storage-text + metadata candidate update. */
  onValueChange: (value: MentionTextValue) => void;
  placeholder?: string;
  maxLength?: number;
  multiline?: boolean;
  style?: StyleProp<TextStyle>;
}

/** React Native Web exposes the editing element directly or via its host ref. */
function webField(input: TextInputInstance | null) {
  if (Platform.OS !== 'web' || !input) return null;
  const host = input as unknown as { _node?: unknown };
  const node = host instanceof HTMLElement ? host : host._node;
  return node instanceof HTMLElement && 'setSelectionRange' in node
    ? (node as HTMLTextAreaElement | HTMLInputElement)
    : null;
}

const MentionTextInput = memo(
  forwardRef<MentionTextInputHandle, MentionTextInputProps>(
    (
      {
        value,
        mentions,
        onValueChange,
        placeholder,
        maxLength,
        multiline = true,
        style,
        onKeyPress,
        ...textInputProps
      },
      ref,
    ) => {
      const theme = useTheme();
      const [showMentionPicker, setShowMentionPicker] = useState(false);
      const [mentionQuery, setMentionQuery] = useState('');
      const [cursorPosition, setCursorPosition] = useState(0);
      const textInputRef = useRef<TextInputInstance>(null);
      const [contentHeight, setContentHeight] = useState<number | undefined>(undefined);
      const searchCache = useMentionSearchCache();
      const pickerQuery = showMentionPicker ? mentionQuery : '';
      const { users: pickerUsers, loading: pickerLoading } = useMentionSearchResults(
        pickerQuery,
        searchCache,
      );
      const displayValue = useMemo(
        () => storageTextToDisplayText(value, mentions),
        [value, mentions],
      );
      // Only typing can open the tag picker. Hashtags are searched remotely,
      // while a currency prefix is matched exclusively against the local registry.
      const [tagOpen, setTagOpen] = useState(false);
      const typedHashtag = useMemo(
        () => (tagOpen ? activeHashtag(displayValue, cursorPosition) : null),
        [tagOpen, displayValue, cursorPosition],
      );
      const typedCashtag = useMemo(
        () => (tagOpen && !typedHashtag ? activeCashtag(displayValue, cursorPosition) : null),
        [tagOpen, typedHashtag, displayValue, cursorPosition],
      );
      const hashtags = useHashtagSuggestions(typedHashtag?.query ?? null);
      const tagCount = typedCashtag?.symbols.length ?? hashtags.length;
      const [activeTagIndex, setActiveTagIndex] = useState(0);
      useEffect(() => {
        setActiveTagIndex(0);
      }, [hashtags, typedCashtag]);
      // The highlighted row. The field owns it, not the list: its arrow keys move
      // it, and a pointer over a row reports it back through the list.
      const [activeIndex, setActiveIndex] = useState(0);
      useEffect(() => {
        setActiveIndex(0);
      }, [pickerQuery, pickerUsers]);

      // A lookup for a completed handle resolves after the author has kept
      // typing, so it applies to the value as it is THEN, not as it was.
      const latestRef = useRef({ value, mentions, onValueChange });
      useEffect(() => {
        latestRef.current = { value, mentions, onValueChange };
      }, [value, mentions, onValueChange]);
      const mountedRef = useRef(true);
      useEffect(() => {
        mountedRef.current = true;
        return () => {
          mountedRef.current = false;
        };
      }, []);

      // A typed `@handle` the author has finished (a space, newline or
      // punctuation follows it) becomes a mention exactly as if it had been
      // picked, when the picker's search names that account and no other. The
      // answer comes from the session's search cache; only a handle nothing has
      // searched for yet costs one request, shared by every input in the session.
      const resolveCompletedHandles = useCallback(
        (candidate: MentionTextValue): MentionTextValue => {
          const { value: resolved, pending } = resolveTypedMentions(
            candidate,
            searchCache.findUser,
            { completedOnly: true },
          );
          for (const handle of pending) {
            searchCache
              .search(handle)
              .then(() => {
                if (!mountedRef.current) return;
                const latest = latestRef.current;
                const current = { text: latest.value, mentions: [...latest.mentions] };
                const next = resolveTypedMentions(current, searchCache.findUser, {
                  completedOnly: true,
                }).value;
                if (next !== current) latest.onValueChange(next);
              })
              .catch((error) => {
                logger.warn('Typed mention lookup failed', { handle, error });
              });
          }
          return resolved;
        },
        [searchCache],
      );

      // Native: use onContentSizeChange to track height
      const handleContentSizeChange = useCallback(
        (event: TextInputContentSizeChangeEvent) => {
          if (Platform.OS !== 'web' && multiline) {
            setContentHeight(event.nativeEvent.contentSize.height);
          }
        },
        [multiline],
      );

      // Web: auto-grow textarea using scrollHeight technique
      // (CSS Tricks: set height to auto, then to scrollHeight)
      const autoGrowWeb = useCallback(() => {
        if (!multiline) return;
        const el = webField(textInputRef.current);
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = `${el.scrollHeight}px`;
      }, [multiline]);

      useEffect(() => {
        autoGrowWeb();
      }, [value, autoGrowWeb]);

      // Handle text change
      const handleTextChange = useCallback(
        (text: string) => {
          // Text from input is in display format (@name)
          // We need to convert to storage format for the parent component
          const storageText = displayTextToStorageText(text, mentions);
          onValueChange(resolveCompletedHandles({ text: storageText, mentions: [...mentions] }));

          setTagOpen(true);

          // Check if user is typing a mention
          const cursorPos = cursorPosition;
          const textBeforeCursor = text.substring(0, cursorPos);
          const lastAtSymbol = textBeforeCursor.lastIndexOf('@');

          if (lastAtSymbol !== -1) {
            const textAfterAt = textBeforeCursor.substring(lastAtSymbol + 1);

            // Check if it's a valid mention query (no spaces)
            const hasSpace = textAfterAt.includes(' ');
            const hasNewline = textAfterAt.includes('\n');

            if (!hasSpace && !hasNewline && textAfterAt.length >= 0) {
              setMentionQuery(textAfterAt);
              setShowMentionPicker(true);
            } else {
              setShowMentionPicker(false);
              setMentionQuery('');
            }
          } else {
            setShowMentionPicker(false);
            setMentionQuery('');
          }
        },
        [cursorPosition, mentions, onValueChange, resolveCompletedHandles],
      );

      // Handle selection change to track cursor position
      const handleSelectionChange = useCallback((event: TextInputSelectionChangeEvent) => {
        setCursorPosition(event.nativeEvent.selection.start);
      }, []);

      // Replacing a controlled textarea's value puts its caret at the very end.
      // Restore the insertion point once React commits this edit, before paint.
      const pendingCaret = useRef<{ text: string; at: number } | null>(null);
      const placeCaret = useCallback((text: string, at: number) => {
        if (Platform.OS === 'web') {
          pendingCaret.current = { text, at };
        } else {
          setTimeout(() => {
            textInputRef.current?.setNativeProps?.({ selection: { start: at, end: at } });
          }, 10);
        }
        setCursorPosition(at);
      }, []);
      useLayoutEffect(() => {
        const pending = pendingCaret.current;
        if (!pending) return;
        pendingCaret.current = null;
        if (pending.text !== displayValue || pending.at !== cursorPosition) return;
        const el = webField(textInputRef.current);
        if (el && el.ownerDocument.activeElement === el) {
          el.setSelectionRange(pending.at, pending.at);
        }
      }, [displayValue, cursorPosition]);

      // Handle user selection from mention picker
      const handleMentionSelect = useCallback(
        (user: MentionUser) => {
          // Convert current storage value to display to find @ position
          const currentDisplayValue = storageTextToDisplayText(value, mentions);
          const textBeforeCursor = currentDisplayValue.substring(0, cursorPosition);
          const textAfterCursor = currentDisplayValue.substring(cursorPosition);
          const lastAtSymbol = textBeforeCursor.lastIndexOf('@');

          if (lastAtSymbol !== -1) {
            // Store mention metadata first
            const newMention: MentionData = {
              userId: user.id,
              username: user.username,
              displayName: user.displayName?.trim() || user.username,
            };

            const updatedMentions = mergeMentionData(mentions, [newMention]);

            // Display format uses @username (handle)
            const displayMentionText = `@${user.username}`;

            // Build display text (for cursor positioning)
            const newDisplayText =
              currentDisplayValue.substring(0, lastAtSymbol) +
              displayMentionText +
              ' ' +
              textAfterCursor;

            // Build storage text (what we send to parent)
            // We need to convert the new display text with updated mentions
            const storageText = displayTextToStorageText(newDisplayText, updatedMentions);

            // The parent owns reconciliation across this post's primary body and
            // every language rendition.
            onValueChange({ text: storageText, mentions: updatedMentions });

            // Move cursor after mention in display text
            placeCaret(newDisplayText, lastAtSymbol + displayMentionText.length + 1);
          }

          setShowMentionPicker(false);
          setMentionQuery('');
        },
        [value, cursorPosition, mentions, onValueChange, placeCaret],
      );

      const handleTagSelect = (tag: string) => {
        const active = typedCashtag ?? typedHashtag;
        if (!active) return;
        const after = displayValue.substring(cursorPosition);
        const completed = `${typedCashtag?.sign ?? '#'}${tag} `;
        const next = displayValue.substring(0, active.start) + completed + after.replace(/^ /, '');
        onValueChange({
          text: displayTextToStorageText(next, mentions),
          mentions: [...mentions],
        });
        placeCaret(next, active.start + completed.length);
        setTagOpen(false);
      };

      // The first composer sits directly below the screen header. A list pinned
      // above that field would be clipped and its taps would hit the header.
      // Bloom positions the panel in the viewport and tracks scroll and the IME.
      const field = useRef<ComponentRef<typeof View>>(null);
      const listboxId = useId();
      const anchor = useMemo<SuggestionAnchor>(
        () => ({
          contextRef: field,
          getRect: () => {
            const node = field.current;
            return Platform.OS === 'web' && node instanceof Element
              ? node.getBoundingClientRect()
              : null;
          },
        }),
        [],
      );
      const onOpenChange = useCallback((open: boolean) => {
        if (open) return;
        setShowMentionPicker(false);
        setMentionQuery('');
        setTagOpen(false);
      }, []);
      const panel = { anchor, listboxId, onOpenChange };
      const showPeople = pickerQuery.length > 0;
      const tagIndex = Math.min(activeTagIndex, tagCount - 1);
      const highlightedTag = typedCashtag?.symbols[tagIndex]?.symbol ?? hashtags[tagIndex]?.tag;
      const highlighted = showPeople ? pickerUsers[activeIndex]?.id : highlightedTag;

      // The pickers' keyboard, on web: ↑/↓ move the highlight (wrapping), Enter or
      // Tab takes it instead of breaking a line, Escape dismisses the list. With no
      // list open every key is the field's own. Web only: a phone's return key also
      // arrives as "Enter" and cannot be prevented there, so it would both take a
      // row AND break the line — on native the rows are tapped.
      const handleKeyPress = (event: TextInputKeyPressEvent) => {
        const web = Platform.OS === 'web';
        const mentionOpen = web && showPeople;
        const tagsOpen = web && !mentionOpen && tagCount > 0;
        const count = mentionOpen ? pickerUsers.length : tagCount;
        const move = mentionOpen ? setActiveIndex : setActiveTagIndex;
        const key = event.nativeEvent.key;
        let handled = false;
        if ((mentionOpen || tagsOpen) && key === 'Escape') {
          onOpenChange(false);
          handled = true;
        } else if ((mentionOpen || tagsOpen) && count > 0 && key === 'ArrowDown') {
          move((index) => (index + 1) % count);
          handled = true;
        } else if ((mentionOpen || tagsOpen) && count > 0 && key === 'ArrowUp') {
          move((index) => (index - 1 + count) % count);
          handled = true;
        } else if ((mentionOpen || tagsOpen) && count > 0 && (key === 'Enter' || key === 'Tab')) {
          if (mentionOpen) {
            const user = pickerUsers[Math.min(activeIndex, count - 1)];
            if (user) handleMentionSelect(user);
          } else if (highlightedTag) {
            handleTagSelect(highlightedTag);
          }
          handled = true;
        }
        if (handled) {
          event.preventDefault();
          return;
        }
        onKeyPress?.(event);
      };

      // Expose imperative methods via ref
      useImperativeHandle(
        ref,
        () => ({
          insertTextAtCursor: (text: string) => {
            const displayValue = storageTextToDisplayText(value, mentions);
            const pos = Math.min(cursorPosition, displayValue.length);
            const before = displayValue.substring(0, pos);
            const after = displayValue.substring(pos);
            const newDisplayText = before + text + after;

            // Convert back to storage format
            const storageText = displayTextToStorageText(newDisplayText, mentions);
            onValueChange({ text: storageText, mentions: [...mentions] });

            placeCaret(newDisplayText, pos + text.length);
          },
          focus: () => {
            textInputRef.current?.focus();
          },
        }),
        [value, cursorPosition, mentions, onValueChange, placeCaret],
      );

      const inputStyle = useMemo(
        () => [
          styles.textInput,
          Platform.OS !== 'web' &&
            multiline &&
            contentHeight !== undefined && { height: contentHeight },
          style,
        ],
        [multiline, contentHeight, style],
      );

      return (
        <View ref={field} collapsable={false}>
          <TextInput
            ref={textInputRef}
            {...(Platform.OS === 'web' && (showPeople || tagCount > 0)
              ? {
                  'aria-autocomplete': 'list',
                  'aria-controls': listboxId,
                  'aria-activedescendant': highlighted
                    ? suggestionOptionId(listboxId, highlighted)
                    : undefined,
                }
              : {})}
            value={displayValue}
            onChangeText={handleTextChange}
            onSelectionChange={handleSelectionChange}
            onContentSizeChange={handleContentSizeChange}
            onKeyPress={handleKeyPress}
            placeholder={placeholder}
            placeholderTextColor={theme.colors.textTertiary}
            maxLength={maxLength}
            multiline={multiline}
            className="text-foreground"
            style={inputStyle}
            {...textInputProps}
          />

          {!showPeople && tagCount > 0 && (
            <HashtagPicker
              panel={panel}
              hashtags={hashtags}
              cashtags={typedCashtag?.symbols}
              activeIndex={tagIndex}
              onActiveIndexChange={setActiveTagIndex}
              onSelect={handleTagSelect}
            />
          )}

          {showPeople && (
            <MentionPicker
              panel={panel}
              users={pickerUsers}
              loading={pickerLoading}
              activeIndex={activeIndex}
              onActiveIndexChange={setActiveIndex}
              onSelect={handleMentionSelect}
            />
          )}
        </View>
      );
    },
  ),
);

MentionTextInput.displayName = 'MentionTextInput';

const styles = StyleSheet.create({
  textInput: {
    fontSize: 16,
    textAlignVertical: 'top',
    ...Platform.select({
      web: asTextStyle({
        outlineStyle: 'none',
        outlineWidth: 0,
        resize: 'none',
        overflow: 'hidden',
      }),
    }),
  },
});

export default MentionTextInput;
export type { MentionTextInputProps };
export type { MentionData, MentionTextValue } from '@/utils/mentions';
