import { defineZodSchema } from 'zodvex/mini/server'

import { Activity0000Model } from './models/activity_0000'
import { Comment0001Model } from './models/comment_0001'
import { Document0002Model } from './models/document_0002'
import { Notification0003Model } from './models/notification_0003'
import { Project0004Model } from './models/project_0004'
import { Task0005Model } from './models/task_0005'
import { User0006Model } from './models/user_0006'
import { Activity0007Model } from './models/activity_0007'
import { Comment0008Model } from './models/comment_0008'
import { Document0009Model } from './models/document_0009'
import { Notification0010Model } from './models/notification_0010'

export default defineZodSchema({
  activities_0000: Activity0000Model,
  comments_0001: Comment0001Model,
  documents_0002: Document0002Model,
  notifications_0003: Notification0003Model,
  projects_0004: Project0004Model,
  tasks_0005: Task0005Model,
  users_0006: User0006Model,
  activities_0007: Activity0007Model,
  comments_0008: Comment0008Model,
  documents_0009: Document0009Model,
  notifications_0010: Notification0010Model,
})
