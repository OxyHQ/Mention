import { useState } from 'react';
import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { Checkbox } from '@oxy.so/bloom/checkbox';
import { Field } from '@oxy.so/bloom/field';
import { RadioGroup } from '@/components/forms/RadioGroup';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import { Textarea } from '@oxy.so/bloom/textarea';
import type { ContentClaimCounterNotice } from '@oxy.so/contracts';
import {
  CONTENT_CLAIM_COUNTER_NOTICE_LIMITS as limits,
  COUNTER_NOTICE_STATEMENTS,
  STATEMENT_LIMITS,
} from '@oxy.so/contracts/client';
import { reasons, type Reason } from './decision';
import type { useDecision } from './useDecision';

interface FormProps {
  busy: boolean;
  sending: boolean;
  feedback?: string;
  submit: ReturnType<typeof useDecision>['submit'];
}

function Problem({ message }: { message?: string }) {
  return message ? (
    <Text accessibilityRole="alert" accessibilityLiveRegion="polite" className="text-destructive">
      {message}
    </Text>
  ) : null;
}

export function AppealForm({
  deadline,
  busy,
  sending,
  feedback,
  submit,
}: FormProps & { deadline?: string }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState<Reason>();
  const [statement, setStatement] = useState('');
  const label = t('moderation.appeal.form.reason');
  const more = t('moderation.appeal.form.more');
  return (
    <>
      <Text className="text-foreground">{t('moderation.appeal.form.intro')}</Text>
      {deadline ? (
        <Text className="text-muted-foreground">
          {t('moderation.appeal.form.deadline', { date: deadline })}
        </Text>
      ) : null}
      <Field label={label}>
        <RadioGroup<Reason>
          label={label}
          value={reason}
          onValueChange={setReason}
          disabled={busy}
          options={reasons.map((value) => ({
            value,
            label: t(`moderation.appeal.reason.${value}`),
          }))}
        />
      </Field>
      <Field label={more}>
        <Textarea
          accessibilityLabel={more}
          disabled={busy}
          value={statement}
          onChangeText={setStatement}
          maxLength={STATEMENT_LIMITS.maxAppealStatement}
          showCount
          rows={4}
        />
      </Field>
      <Problem message={feedback} />
      <Button
        tone="accent"
        appearance="solid"
        disabled={busy || !reason}
        loading={sending}
        onPress={() => {
          if (reason) void submit({ kind: 'appeal', reason, statement });
        }}
      >
        {t('moderation.appeal.form.send')}
      </Button>
    </>
  );
}

const textFields = {
  name: { path: 'subscriber.name', maxLength: limits.maxName, rows: 1 },
  address: { path: 'subscriber.address', maxLength: limits.maxAddress, rows: 3 },
  phone: { path: 'subscriber.phone', maxLength: limits.maxPhone, rows: 1 },
  email: { path: 'subscriber.email', maxLength: limits.maxEmail, rows: 1 },
  description: { path: 'material.description', maxLength: limits.maxMaterial, rows: 3 },
  location: { path: 'material.location', maxLength: limits.maxLocation, rows: 2 },
  explanation: { path: 'explanation', maxLength: limits.maxExplanation, rows: 4 },
  signature: { path: 'signature', maxLength: limits.maxSignature, rows: 1 },
};
type Name = keyof typeof textFields;
type Consent = keyof typeof COUNTER_NOTICE_STATEMENTS;
const names = Object.keys(textFields) as Name[];
const consents = Object.keys(COUNTER_NOTICE_STATEMENTS) as Consent[];

function valid(name: Name, text: string) {
  if (!text || text.length > textFields[name].maxLength) return false;
  switch (name) {
    case 'description':
      return text.length >= limits.minMaterial;
    case 'explanation':
      return text.length >= limits.minExplanation;
    case 'phone':
      return text.length >= limits.minPhone && /^\+?[0-9 ().-]+$/.test(text);
    case 'email':
      return /^[^@\s]+@[^@.\s][^@\s]*\.[^@.\s]+$/.test(text);
    default:
      return true;
  }
}

interface NoticeProps extends FormProps {
  reference: string;
  rejected?: string[];
}

export function CounterNoticeForm({
  reference,
  rejected,
  busy,
  sending,
  feedback,
  submit,
}: NoticeProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Partial<Record<Name, string>>>({});
  const [checked, setChecked] = useState<Partial<Record<Consent, boolean>>>({});
  const [touched, setTouched] = useState<Partial<Record<Name, boolean>>>({});
  const [edited, setEdited] = useState<Record<string, boolean>>({});
  const value = (name: Name) => draft[name]?.trim() ?? '';
  const refused = (path: string) => rejected?.includes(path) && !edited[path];
  const ready =
    names.every((name) => valid(name, value(name)) && !refused(textFields[name].path)) &&
    consents.every((key) => checked[key] && !refused(`statements.${key}`));

  function send() {
    if (!ready || busy) return;
    const notice: ContentClaimCounterNotice = {
      reference,
      subscriber: {
        name: value('name'),
        address: value('address'),
        phone: value('phone'),
        email: value('email'),
      },
      material: { description: value('description'), location: value('location') },
      explanation: value('explanation'),
      statements: { perjury: true, jurisdiction: true, serviceOfProcess: true, disclosure: true },
      signature: value('signature'),
    };
    setEdited({});
    void submit({ kind: 'notice', notice });
  }

  function input(name: Name) {
    const { path, maxLength, rows } = textFields[name];
    const label = t(`moderation.appeal.counter.${name}`);
    const invalid = refused(path) || (touched[name] && !valid(name, value(name)));
    const message = ['description', 'email', 'explanation', 'phone'].includes(name)
      ? name
      : 'required';
    const props = {
      accessibilityLabel: label,
      disabled: busy,
      maxLength,
      value: draft[name] ?? '',
      onBlur: () => setTouched((old) => ({ ...old, [name]: true })),
      onChangeText: (text: string) => {
        setDraft((old) => ({ ...old, [name]: text }));
        if (refused(path)) setEdited((old) => ({ ...old, [path]: true }));
      },
    };
    return (
      <Field
        key={name}
        label={label}
        error={invalid ? t(`moderation.appeal.counter.error.${message}`) : null}
      >
        {rows === 1 ? (
          <TextFieldInput
            {...props}
            label={label}
            placeholder={null}
            autoCorrect={false}
            autoCapitalize={name === 'email' ? 'none' : 'words'}
            keyboardType={
              name === 'phone' ? 'phone-pad' : name === 'email' ? 'email-address' : 'default'
            }
          />
        ) : (
          <Textarea {...props} rows={rows} />
        )}
      </Field>
    );
  }
  return (
    <>
      <Text className="text-muted-foreground">
        {t('moderation.appeal.counter.claim', { reference })}
      </Text>
      <Text className="text-foreground">{t('moderation.appeal.counter.intro')}</Text>
      <Text className="text-muted-foreground">{t('moderation.appeal.counter.timing')}</Text>
      {names.filter((name) => name !== 'signature').map(input)}
      {consents.map((key) => {
        const path = `statements.${key}`;
        return (
          <Field
            key={key}
            error={refused(path) ? t('moderation.appeal.counter.error.statement') : null}
          >
            <Checkbox
              label={COUNTER_NOTICE_STATEMENTS[key]}
              checked={!!checked[key]}
              disabled={busy}
              onCheckedChange={(next) => {
                setChecked((old) => ({ ...old, [key]: next }));
                if (refused(path)) setEdited((old) => ({ ...old, [path]: true }));
              }}
            />
          </Field>
        );
      })}
      {input('signature')}
      <Problem message={feedback} />
      <Button
        tone="accent"
        appearance="solid"
        disabled={busy || !ready}
        loading={sending}
        onPress={send}
      >
        {t('moderation.appeal.counter.send')}
      </Button>
    </>
  );
}
