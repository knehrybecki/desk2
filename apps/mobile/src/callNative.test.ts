import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {expect,it} from 'vitest';
const root=resolve(import.meta.dirname,'../modules/desk-calls');
it('Android declares full-screen permission, private ringing channel and checks Android 14 user grant',()=>{
 const manifest=readFileSync(resolve(root,'android/src/main/AndroidManifest.xml'),'utf8');
 const kotlin=readFileSync(resolve(root,'android/src/main/java/expo/modules/deskcalls/DeskCallsModule.kt'),'utf8');
 expect(manifest).toContain('android.permission.USE_FULL_SCREEN_INTENT');
 for(const flag of ['canUseFullScreenIntent','setFullScreenIntent','USAGE_NOTIFICATION_RINGTONE','VISIBILITY_PRIVATE','IMPORTANCE_HIGH','FLAG_IMMUTABLE','POST_NOTIFICATIONS','setTimeoutAfter(60_000)'])expect(kotlin).toContain(flag);
 expect(kotlin).not.toContain('requestPermissions');
});
it('iPhone keeps silent-aware foreground tone and wires CallKit + PushKit VoIP for Apple Developer builds',()=>{
 const swift=readFileSync(resolve(root,'ios/DeskCallsModule.swift'),'utf8');
 expect(swift).toContain('setCategory(.ambient');expect(swift).toContain('withTimeInterval: 60');
 expect(swift).toContain('CXProvider');expect(swift).toContain('PKPushRegistry');
 expect(swift).toContain('reportNewIncomingCall');
});
