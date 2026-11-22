import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { AI_PROVIDER_IDS } from './ai-providers';
import type { AiProviderId } from './ai-providers';

// The assistant settings saved from the "Configurar asistente" screen. There
// is one document per installation; the API key is only stored sealed.

export const AI_SETTINGS_SCOPE = 'installation';

@Schema({ timestamps: true, collection: 'aisettings' })
export class AiSettings {
  /** Always AI_SETTINGS_SCOPE. */
  @Prop({ required: true, unique: true, index: true })
  scope!: string;

  @Prop({ type: String, required: true, enum: [...AI_PROVIDER_IDS] })
  provider!: AiProviderId;

  @Prop({ required: true })
  model!: string;

  @Prop({ type: String, default: null })
  baseUrl!: string | null;

  /** secret-box format; never returned to a client. */
  @Prop({ type: String, default: null })
  apiKeySealed!: string | null;

  /** Last 4 characters, only for keys of 12 or more characters. */
  @Prop({ type: String, default: null })
  apiKeyHint!: string | null;

  @Prop({ type: Number, default: null })
  maxOutputTokens!: number | null;

  @Prop({ type: String, default: null })
  reasoningEffort!: string | null;

  @Prop({ type: String, default: null })
  updatedBy!: string | null;
}

export const AiSettingsSchema = SchemaFactory.createForClass(AiSettings);
