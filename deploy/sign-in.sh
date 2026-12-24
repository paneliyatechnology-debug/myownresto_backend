#!/usr/bin/env bash
set -euo pipefail
umask 077
export SUPABASE_TELEMETRY_DISABLED=1
tools=/tmp/table-switch-qa/cloud-tools
cd "$tools"
echo '1/3  Supabase — sign in for PostgreSQL'
./supabase orgs list >/dev/null 2>&1 || ./supabase login
echo '2/3  GitHub — sign in for the private backend repository'
./gh_2.108.0_linux_amd64/bin/gh auth status --hostname github.com >/dev/null 2>&1 || ./gh_2.108.0_linux_amd64/bin/gh auth login --hostname github.com --git-protocol https --web --skip-ssh-key
echo '3/3  Render — sign in for the free API service'
./cli_v2.46.1 whoami >/dev/null 2>&1 || ./cli_v2.46.1 login
echo 'Account sign-in complete. No code or data uploaded by this script.'
