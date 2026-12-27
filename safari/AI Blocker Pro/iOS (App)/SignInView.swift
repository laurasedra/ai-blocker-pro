import SwiftUI

struct SignInView: View {
    @EnvironmentObject var auth: SupabaseAuth
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var password = ""
    @State private var isSignUp: Bool
    private let message: String

    init(startWithSignUp: Bool = false,
         message: String = "You only need an account for Pro. The free blocker works without one.") {
        _isSignUp = State(initialValue: startWithSignUp)
        self.message = message
    }

    var body: some View {
        VStack(spacing: 20) {
            Spacer()
            AppMark()
            Text(isSignUp ? "Create your account" : "Sign in")
                .font(.title2.weight(.bold))
            Text(message)
                .font(.footnote).foregroundStyle(.secondary)
                .multilineTextAlignment(.center).padding(.horizontal)

            VStack(spacing: 12) {
                TextField("Email", text: $email)
                    .textContentType(.emailAddress).keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .padding(12)
                    .cardBackground(cornerRadius: 10)
                SecureField("Password", text: $password)
                    .textContentType(isSignUp ? .newPassword : .password)
                    .padding(12)
                    .cardBackground(cornerRadius: 10)
            }
            .padding(.horizontal)

            if let error = auth.errorMessage {
                Text(error).font(.footnote).foregroundStyle(.red)
                    .multilineTextAlignment(.center).padding(.horizontal)
            }

            Button {
                Task {
                    if isSignUp { await auth.signUp(email: email, password: password) }
                    else { await auth.signIn(email: email, password: password) }
                }
            } label: {
                HStack {
                    if auth.isLoading { ProgressView().tint(.white) }
                    Text(isSignUp ? "Create account" : "Sign in").fontWeight(.semibold)
                }
                .frame(maxWidth: .infinity).padding(14)
                .background(.tint, in: RoundedRectangle(cornerRadius: 12))
                .foregroundStyle(.white)
            }
            .disabled(email.isEmpty || password.isEmpty || auth.isLoading)
            .padding(.horizontal)

            Button {
                isSignUp.toggle(); auth.errorMessage = nil
            } label: {
                Text(isSignUp ? "Already have an account? Sign in"
                              : "New here? Create an account").font(.footnote)
            }
            Button("Not now") { dismiss() }.font(.footnote)
            Spacer()
        }
        .padding()
    }
}
