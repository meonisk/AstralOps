use strict;
use warnings;
use Fcntl qw(O_RDONLY O_DIRECTORY O_NOFOLLOW O_NONBLOCK);
use Encode qw(decode FB_CROAK);
use JSON::PP;
binmode STDOUT, ':raw';
my ($root, $mode, $offset, @parts) = @ARGV;
die "Invalid root" unless $root =~ m{^/};
chdir $root or die "Project directory unavailable";
my $leaf = $mode eq 'file' ? pop @parts : undef;
for my $part (@parts) {
    die "Invalid directory" if $part eq '' || $part eq '.' || $part eq '..' || $part =~ m{/};
    sysopen(my $dir, $part, O_RDONLY | O_DIRECTORY | O_NOFOLLOW) or die "Directory unavailable";
    chdir $dir or die "Directory unavailable";
}
my $result;
if ($mode eq 'file') {
    die "Invalid file" unless defined $leaf && length $leaf && $leaf !~ m{/} && $leaf ne '.' && $leaf ne '..';
    sysopen(my $file, $leaf, O_RDONLY | O_NOFOLLOW | O_NONBLOCK) or die "File unavailable";
    die "Regular file required" unless -f $file;
    my $size = -s $file;
    my $bytes = '';
    my $count = sysread($file, $bytes, 65536);
    die "Read failed" unless defined $count;
    my $text = eval { decode('UTF-8', $bytes, FB_CROAK) };
    $result = {size => $size, text => $text, truncated => $size > $count ? JSON::PP::true : JSON::PP::false};
    $result->{text} = undef if defined $text && $text =~ /[\x00-\x08\x0e-\x1f]/;
} else {
    opendir(my $dir, '.') or die "Directory unavailable";
    my @entries;
    my $seen = 0;
    my $more = 0;
    while (defined(my $name = readdir $dir)) {
        next if $name eq '.' || $name eq '..';
        next if $seen++ < $offset;
        if (@entries >= 200) { $more = 1; last; }
        my @stat = lstat $name;
        next unless @stat;
        my $kind = -l _ ? 'link' : -d _ ? 'dir' : -f _ ? 'file' : 'special';
        my $label = eval { decode('UTF-8', $name, FB_CROAK) };
        next unless defined $label;
        push @entries, {name => $label, kind => $kind, size => $stat[7]};

    }

    $result = {entries => [sort { ($b->{kind} eq 'dir') <=> ($a->{kind} eq 'dir') || lc($a->{name}) cmp lc($b->{name}) } @entries],
        next_offset => $seen - ($more ? 1 : 0), truncated => $more ? JSON::PP::true : JSON::PP::false};
}
print JSON::PP->new->utf8->encode($result);
