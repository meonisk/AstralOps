use strict;
use warnings;
use Fcntl qw(O_RDONLY O_DIRECTORY O_NOFOLLOW O_NONBLOCK);
use Encode qw(encode decode FB_CROAK);
use JSON::PP;
binmode STDIN, ':raw';
binmode STDOUT, ':raw';
my $batch = decode_json(do { local $/; <STDIN> });
sub snapshot {
    my ($path) = @_;
    my @parts = split '/', encode('UTF-8', $path), -1;
    return if !@parts || grep { $_ eq '' || $_ eq '.' || $_ eq '..' || /\0/ } @parts;
    chdir '/workspace' or die "Workspace offline";
    my $leaf = pop @parts;
    for my $part (@parts) {
        sysopen(my $dir, $part, O_RDONLY|O_DIRECTORY|O_NOFOLLOW) or return;
        chdir $dir or return;
    }
    sysopen(my $file, $leaf, O_RDONLY|O_NOFOLLOW|O_NONBLOCK) or return;
    return unless -f $file;
    my $size = -s $file;
    return {size=>$size} if $size > 65536;
    local $/;
    my $bytes = '';
    my $count = read($file,$bytes,65537);
    return {size=>$size} unless defined $count && $count == $size && $bytes !~ /[\x00-\x08\x0e-\x1f]/;
    my $text = eval { decode('UTF-8',$bytes,FB_CROAK) };
    return {size=>$size,text=>$text};
}
for my $row (@{$batch->{rows}}) {
    $row->{file}=snapshot($row->{path}) unless $row->{kind} eq 'delete' || $row->{kind} eq 'gap';
}
print encode_json($batch);
