#!/usr/bin/env bash
# Host-only JNI boundary + registry tests. No Android device, desktop peer or account.
set -euo pipefail
: "${JAVA_HOME:?Point JAVA_HOME at a JDK}"
: "${KOTLIN_TEST_CLASSPATH:?Provide compiler, stdlib, script-runtime, reflect, daemon, coroutines, annotations, JUnit 4 and Hamcrest jars}"
HERE="$(cd "$(dirname "$0")" && pwd)"
ANDROID="$HERE/../modules/desk-iroh/android"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
case "$(uname -s)" in
  Darwin) PLATFORM=darwin; LINK=-dynamiclib; LIB=libdesk_iroh_android.dylib ;;
  Linux) PLATFORM=linux; LINK=-shared; LIB=libdesk_iroh_android.so ;;
  *) echo "Use Gradle/JUnit and instrumentation tests on this host." >&2; exit 1 ;;
esac
c++ -std=c++17 "$LINK" -fPIC -Wall -Wextra -Werror \
  -I"$JAVA_HOME/include" -I"$JAVA_HOME/include/$PLATFORM" -I"$HERE/desk-iroh" \
  "$ANDROID/src/main/cpp/bridge.cpp" "$HERE/tests/jni/fixture.cpp" -o "$OUT/$LIB"
"$JAVA_HOME/bin/java" -cp "$KOTLIN_TEST_CLASSPATH" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
  -no-stdlib -no-reflect -jvm-target 17 -classpath "$KOTLIN_TEST_CLASSPATH" -d "$OUT/classes" \
  "$ANDROID/src/main/java/expo/modules/deskiroh/NativeBridge.kt" \
  "$ANDROID/src/main/java/expo/modules/deskiroh/ClientRegistry.kt" \
  "$ANDROID/src/test/java/expo/modules/deskiroh/ClientRegistryTest.kt" \
  "$HERE/tests/jni/NativeBridgeJvmTest.kt"
"$JAVA_HOME/bin/java" -Djava.library.path="$OUT" -cp "$OUT/classes:$KOTLIN_TEST_CLASSPATH" \
  org.junit.runner.JUnitCore expo.modules.deskiroh.ClientRegistryTest expo.modules.deskiroh.NativeBridgeJvmTest
