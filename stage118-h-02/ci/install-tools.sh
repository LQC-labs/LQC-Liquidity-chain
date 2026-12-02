#!/usr/bin/env bash
set -euo pipefail
tool_dir=$1
downloads=${2:-}
mkdir -p "$tool_dir"
for tool in forge anvil; do
  case "$tool" in
    forge) checksum='/HQddyTanVOJKgvilmZrf8VOf7mhvwrWb59W73w5W5flX7b6zNh9CR6hKZzJwiRRi5Sxk/JOFEYIeKsQx7Teqg==' ;;
    anvil) checksum='+XmShybEaxfCrr0OUUZwYEy2OnYZt5pHH9TzBtLv3+VrK0O/ANuNSVEahqNhKHlgX7GRJ59383ofNhxkRWIYTg==' ;;
  esac
  tarball="$tool_dir/$tool.tgz"
  if [[ -n "$downloads" ]]; then
    cp "$downloads/lqc-$tool-1.7.1.tgz" "$tarball"
  else
    curl --fail --silent --show-error --location --retry 2 \
      "https://registry.npmjs.org/@foundry-rs/$tool-linux-amd64/-/$tool-linux-amd64-1.7.1.tgz" -o "$tarball"
  fi
  [[ "$(openssl dgst -sha512 -binary "$tarball" | openssl base64 -A)" == "$checksum" ]]
  tar -xOzf "$tarball" "package/bin/$tool" > "$tool_dir/$tool"
  chmod 0755 "$tool_dir/$tool"
  "$tool_dir/$tool" --version | grep -E 'Version: 1\.7\.1([^[:alnum:]_]|$)'
done
if [[ -n "$downloads" ]]; then
  cp "$downloads/solc-0.8.30" "$tool_dir/solc"
else
  curl --fail --silent --show-error --location --retry 2 \
    https://binaries.soliditylang.org/linux-amd64/solc-linux-amd64-v0.8.30+commit.73712a01 -o "$tool_dir/solc"
fi
printf '%s  %s\n' 'f3e987dc6ecebd4bd350c48edcbc320b46cf9e3109bd3fc3d88f1acaf4c428f7' "$tool_dir/solc" | sha256sum --check --status
chmod 0755 "$tool_dir/solc"
"$tool_dir/solc" --version | grep -E 'Version: 0\.8\.30\+commit\.73712a01([^[:alnum:]_]|$)'
