# Keep JNI entrypoints invoked from libthree_live_robotics.so
-keep class com.google.threelive.robotics.ThreeLiveRoboticsNative {
    native <methods>;
}
