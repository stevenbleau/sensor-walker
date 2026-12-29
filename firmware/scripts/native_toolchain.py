# PlatformIO pre-script for the laptop (native) environment only.
#
# It checks that the C++ compiler can build a two-line program that includes <string>. If it can,
# nothing is changed. On Steven's Mac (2026-12-29) it cannot, for two reasons:
#   1. PlatformIO's own Python runs under Rosetta (x86_64), and from there the /usr/bin/g++ shim
#      fails with "unable to load libxcrun".
#   2. The Command Line Tools' own copy of the C++ headers is incomplete, so even the real clang++
#      does not find <string> unless it is pointed at the copy inside the macOS SDK.
# So the script tries, in order: the default compiler; the Command Line Tools clang++ called
# directly; and that clang++ with the SDK's header folder named explicitly. The first that works is
# used, through small wrapper scripts named gcc, g++, ar and ranlib that it writes into the build
# folder and puts first on the build's PATH. Nothing is installed and nothing outside the build
# folder is touched.
import os
import stat
import subprocess
import sys
import tempfile

Import("env")  # noqa: F821  (provided by PlatformIO)

PROBE = "#include <string>\nint main() { std::string s(\"ok\"); return s.size() == 2 ? 0 : 1; }\n"


def builds(cxx, flags):
    with tempfile.TemporaryDirectory() as tmp:
        src = os.path.join(tmp, "probe.cpp")
        with open(src, "w") as f:
            f.write(PROBE)
        try:
            cmd = [cxx, "-std=c++11"] + flags + [src, "-o", os.path.join(tmp, "probe")]
            return subprocess.call(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0
        except OSError:
            return False


def choose():
    if builds("g++", []):
        return None
    if sys.platform != "darwin":
        return False
    tools = "/Library/Developer/CommandLineTools/usr/bin/"
    sdk = "/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk"
    for c_flags, cxx_flags in (([], []), (["-isysroot", sdk], ["-isysroot", sdk, "-isystem", sdk + "/usr/include/c++/v1"])):
        if builds(tools + "clang++", cxx_flags):
            return tools, c_flags, cxx_flags
    return False


def wrapper(folder, name, target, flags):
    path = os.path.join(folder, name)
    with open(path, "w") as f:
        f.write("#!/bin/sh\nexec '%s' %s \"$@\"\n" % (target, " ".join("'%s'" % x for x in flags)))
    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


choice = choose()
if choice is False:
    sys.stderr.write("native: no working C++ compiler found. Install or repair the Xcode Command Line Tools "
                     "(xcode-select --install).\n")
elif choice is not None:
    tools, c_flags, cxx_flags = choice
    folder = os.path.join(env.subst("$PROJECT_BUILD_DIR"), "native-toolchain")  # noqa: F821
    os.makedirs(folder, exist_ok=True)
    wrapper(folder, "gcc", tools + "clang", c_flags)
    wrapper(folder, "g++", tools + "clang++", cxx_flags)
    wrapper(folder, "ar", tools + "ar", [])
    wrapper(folder, "ranlib", tools + "ranlib", [])
    env.PrependENVPath("PATH", folder)  # noqa: F821
    print("native: the default g++ does not build here; using " + tools + "clang++ " + " ".join(cxx_flags))
