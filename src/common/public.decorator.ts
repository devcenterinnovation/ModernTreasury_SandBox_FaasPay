import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'isPublic';
/** Skips the internal API-key guard. Use only for routes with their own auth (webhooks) or none (health). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
